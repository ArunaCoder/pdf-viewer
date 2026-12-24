//! A travessia do texto: blocos, parágrafos e a numeração deles.

use std::collections::{HashMap, HashSet};
use std::rc::Rc;

use roxmltree::Node;

use super::fields::Fields;
use super::lists::Counters;
use super::package::Relationships;
use super::sections::{NotePart, RegionKind, Sections};
use super::styles::{NumberingRef, RunProps, alignment, outline_level};
use super::{Definitions, Source, alternate};
use crate::archive::Archive;
use crate::numbering::Numbered;
use crate::sink::{Sink, has_content};
use crate::xml::{child, child_attr, elements};
use crate::{
    Align, Block, Footnote, FootnoteKind, Inline, Limits, Marker, Marks, Omission, PageRegion, Paragraph, Role,
};

/// Uma parte do documento em leitura: o corpo, as notas, um cabeçalho.
#[derive(Default)]
pub struct Part {
    pub rels: Rc<Relationships>,
    pub fields: Fields,
}

impl Part {
    pub fn read(root: Node<'_, '_>, rels: Rc<Relationships>, paged: bool) -> Self {
        Self {
            rels,
            fields: Fields::read(root, paged),
        }
    }
}

/// Onde a travessia está.
#[derive(Debug, Clone, Copy, Default)]
pub struct Place {
    pub depth: usize,
    /// A marca de revisão do trecho: incluído, excluído ou nenhuma.
    pub revision: Marks,
    /// Dentro de uma célula ou linha que o editor não mostra.
    pub covered: bool,
}

impl Place {
    pub const fn deeper(self) -> Self {
        Self {
            depth: self.depth + 1,
            ..self
        }
    }

    pub const fn inserted(self) -> Self {
        if self.is_deleted() {
            return self;
        }
        Self {
            revision: Marks::INSERTED,
            ..self
        }
    }

    pub const fn deleted(self) -> Self {
        Self {
            revision: Marks::DELETED,
            ..self
        }
    }

    pub const fn covered(self) -> Self {
        Self { covered: true, ..self }
    }

    pub const fn is_deleted(self) -> bool {
        self.revision.contains(Marks::DELETED)
    }
}

/// A lista e o nível de um parágrafo numerado.
#[derive(Debug, PartialEq, Eq)]
struct Listed {
    num_id: Rc<str>,
    level: u8,
    /// Se o nível é o mesmo em qualquer editor.
    certain: bool,
}

/// O que o `w:pPr` e o estilo dizem de um parágrafo.
struct Properties {
    heading: Option<u8>,
    align: Align,
    listed: Option<Listed>,
    /// As propriedades de texto que o estilo dá aos trechos.
    run: RunProps,
    /// As da marca do parágrafo, que o número da lista usa.
    mark: RunProps,
    /// A revisão que excluiu ou incluiu a marca do parágrafo.
    is_mark_deleted: bool,
    is_mark_inserted: bool,
    ends_section: bool,
}

/// Os blocos de um contêiner em montagem.
#[derive(Default)]
struct Flow {
    blocks: Vec<Block>,
    /// O texto do parágrafo cuja marca final foi excluída: aceita a revisão, ele se junta ao
    /// parágrafo seguinte.
    carried: Vec<Inline>,
    /// O item de lista que esse parágrafo era.
    carried_item: Option<Listed>,
    /// As caixas de texto ancoradas no que foi lido, à espera do fim do parágrafo.
    boxes: Vec<Block>,
}

impl Flow {
    fn push(&mut self, block: Block) {
        self.blocks.push(block);
        self.blocks.append(&mut self.boxes);
    }
}

/// O que um trecho lido deixou, para decidir se o parágrafo existe para quem lê.
#[derive(Debug, Clone, Copy, Default)]
pub struct Tally {
    /// Quantas coisas fora de exclusão foram escritas.
    pub live: usize,
    /// Quantos trechos ocultos foram pulados.
    pub hidden: usize,
}

pub struct Reader<'s, 'a> {
    pub archive: &'s mut Archive<'a>,
    pub sink: Sink,
    pub definitions: &'s Definitions,
    pub sections: Sections,
    pub part: Part,
    pub tally: Tally,
    /// As caixas de texto já lidas que ainda não têm lugar.
    pub boxes: Vec<Block>,
    /// Os contadores do texto em leitura, no topo, e os dos textos que o contêm.
    stories: Vec<Counters>,
    /// As listas usadas nos textos já encerrados.
    used_elsewhere: HashSet<Rc<str>>,
    /// As notas citadas, na ordem.
    cited: Vec<Citation>,
    by_note: HashMap<(FootnoteKind, String), usize>,
}

/// Uma nota citada no texto, à espera de ser lida.
struct Citation {
    kind: FootnoteKind,
    id: String,
    label: Option<String>,
}

impl<'s, 'a> Reader<'s, 'a> {
    pub fn new(
        archive: &'s mut Archive<'a>,
        sink: Sink,
        definitions: &'s Definitions,
        sections: Sections,
        part: Part,
    ) -> Self {
        Self {
            archive,
            sink,
            definitions,
            sections,
            part,
            tally: Tally::default(),
            boxes: Vec::new(),
            stories: Vec::new(),
            used_elsewhere: HashSet::new(),
            cited: Vec::new(),
            by_note: HashMap::new(),
        }
    }

    /// O corpo do documento.
    pub fn body(&mut self, body: Node<'_, '_>) -> Vec<Block> {
        self.stories.push(Counters::default());
        self.blocks(body, Place::default())
    }

    /// As notas citadas até aqui, e as que elas mesmas citarem.
    pub fn footnotes<'d, 'i>(
        &mut self,
        mut footnotes: NotePart<'d, 'i>,
        mut endnotes: NotePart<'d, 'i>,
    ) -> Vec<Footnote> {
        let mut out = Vec::new();
        while let Some(citation) = self.cited.get(out.len()) {
            let (kind, label) = (citation.kind, citation.label.clone());
            let source = match kind {
                FootnoteKind::Footnote => &mut footnotes,
                FootnoteKind::Endnote => &mut endnotes,
            };
            let note = source.note(&citation.id);
            std::mem::swap(&mut self.part, &mut source.part);
            let blocks = note
                .map(|note| self.story(|reader| reader.blocks(note, Place::default())))
                .unwrap_or_default();
            std::mem::swap(&mut self.part, &mut source.part);
            if note.is_none() {
                self.sink.count(Omission::NoteText);
            }
            out.push(Footnote { kind, label, blocks });
        }
        out
    }

    /// Os cabeçalhos ou rodapés que o documento usa. O de conteúdo igual ao de outro já
    /// lido, comum em documento de várias seções, aparece uma vez.
    pub fn page_regions(&mut self, kind: RegionKind, rels: &Relationships, limits: &Limits) -> Vec<PageRegion> {
        let mut regions: Vec<PageRegion> = Vec::new();
        for (index, (scope, id)) in self.sections.regions(kind).into_iter().enumerate() {
            if index >= limits.max_page_regions || self.sink.is_exhausted() {
                self.sink.notes.truncated = true;
                break;
            }
            let source = rels
                .target(&id)
                .and_then(|path| Source::read(self.archive, path, limits));
            let Some((source, document)) = source.as_ref().and_then(|source| Some((source, source.parse(limits)?)))
            else {
                self.sink.count(Omission::PageRegion);
                continue;
            };
            let root = document.root_element();
            self.part = Part::read(root, Rc::clone(&source.rels), true);
            let blocks = self.story(|reader| reader.blocks(root, Place::default()));
            if has_content(&blocks) && !regions.iter().any(|region| region.blocks == blocks) {
                regions.push(PageRegion { scope, blocks });
            }
        }
        regions
    }

    /// Lê um texto que o Word numera à parte: uma nota, um cabeçalho, uma caixa de texto.
    pub fn story<T>(&mut self, read: impl FnOnce(&mut Self) -> T) -> T {
        self.stories.push(Counters::default());
        let boxes = std::mem::take(&mut self.boxes);
        let result = read(self);
        self.boxes = boxes;
        if let Some(counters) = self.stories.pop() {
            self.used_elsewhere.extend(counters.used().cloned());
        }
        result
    }

    /// Os blocos de `container`: o corpo, uma célula, uma caixa.
    pub fn blocks(&mut self, container: Node<'_, '_>, at: Place) -> Vec<Block> {
        let mut flow = Flow::default();
        self.fill(container, at, &mut flow);
        self.flush(&mut flow);
        flow.blocks
    }

    fn fill(&mut self, container: Node<'_, '_>, at: Place, flow: &mut Flow) {
        if !self.sink.descend(at.depth) {
            return;
        }
        for node in elements(container) {
            if self.sink.is_exhausted() {
                return;
            }
            match node.tag_name().name() {
                "p" => self.paragraph(node, at, flow),
                "tbl" => {
                    self.flush(flow);
                    if let Some(table) = self.table(node, at) {
                        flow.push(Block::Table(table));
                    }
                }
                "altChunk" | "subDoc" => self.omitted_block(Omission::Import, flow),
                "oMath" | "oMathPara" => self.omitted_block(Omission::Equation, flow),
                "sectPr" | "tcPr" => {}
                _ => {
                    if let Some((inner, at)) = self.unwrap(node, at) {
                        self.fill(inner, at, flow);
                    }
                }
            }
        }
    }

    /// O contêiner de fato e o lugar dele, para o elemento que só envolve outros: controle
    /// de conteúdo, revisão, alternativa. O elemento desconhecido também só envolve: o texto
    /// que houver nele aparece.
    pub fn unwrap<'n, 'i>(&mut self, node: Node<'n, 'i>, at: Place) -> Option<(Node<'n, 'i>, Place)> {
        let at = at.deeper();
        match node.tag_name().name() {
            "sdt" => child(node, "sdtContent").map(|content| (content, at)),
            "AlternateContent" => alternate(node).map(|branch| (branch, at)),
            "ins" | "moveTo" => {
                self.sink.notes.tracked_changes = true;
                Some((node, at.inserted()))
            }
            "del" | "moveFrom" => {
                self.sink.notes.tracked_changes = true;
                Some((node, at.deleted()))
            }
            _ => node.has_children().then_some((node, at)),
        }
    }

    fn omitted_block(&mut self, omission: Omission, flow: &mut Flow) {
        self.flush(flow);
        if self.sink.take_block() {
            let mut inlines = Vec::new();
            self.sink.omit(&mut inlines, omission);
            flow.push(plain_paragraph(inlines));
        }
    }

    /// Fecha o parágrafo que esperava o seguinte e não o teve.
    fn flush(&mut self, flow: &mut Flow) {
        let item = flow.carried_item.take();
        if !flow.carried.is_empty() {
            let inlines = std::mem::take(&mut flow.carried);
            flow.push(Block::Paragraph(Paragraph {
                role: Role::Body,
                marker: item.map(|item| self.unsure(&item)),
                align: Align::Start,
                inlines,
            }));
        }
        flow.blocks.append(&mut flow.boxes);
    }

    fn paragraph(&mut self, node: Node<'_, '_>, at: Place, flow: &mut Flow) {
        if !self.sink.take_block() {
            return;
        }
        let properties = self.properties(node);
        if properties.is_mark_deleted || properties.is_mark_inserted {
            self.sink.notes.tracked_changes = true;
        }
        let before = self.tally;
        let first_box = self.boxes.len();
        let mut inlines = Vec::new();
        self.inlines(node, &properties.run, at.deeper(), &mut inlines);
        let is_live = self.tally.live > before.live;
        let has_hidden = self.tally.hidden > before.hidden;
        flow.boxes.extend(self.boxes.drain(first_box..));
        if properties.ends_section {
            self.sections.advance();
        }

        if properties.is_mark_deleted || at.is_deleted() {
            self.deleted_paragraph(properties, is_live, inlines, flow);
            return;
        }
        // Só tem a quebra de seção, ou só texto oculto: o editor pode contar o item ou não.
        let is_unseen = has_hidden || properties.mark.is_hidden() || properties.ends_section;
        if inlines.is_empty() && flow.boxes.is_empty() && flow.carried.is_empty() && is_unseen {
            if let Some(listed) = &properties.listed {
                self.blur(listed);
            }
            return;
        }
        let carried_item = flow.carried_item.take();
        let is_joined = !flow.carried.is_empty() && carried_item != properties.listed;
        let marker = match &properties.listed {
            Some(listed) if at.covered => {
                self.blur(listed);
                None
            }
            // Dois parágrafos de listas diferentes que viram um: qual das duas fica depende
            // do editor.
            listed if is_joined => {
                if let Some(carried) = &carried_item {
                    self.blur(carried);
                }
                listed.as_ref().or(carried_item.as_ref()).map(|item| self.unsure(item))
            }
            Some(listed) => self.marker(listed, &properties.mark),
            None => None,
        };
        let mut content = std::mem::take(&mut flow.carried);
        content.append(&mut inlines);
        flow.push(Block::Paragraph(Paragraph {
            role: role(&properties),
            marker,
            align: properties.align,
            inlines: content,
        }));
    }

    /// Um parágrafo cuja marca foi excluída. Aceita a revisão, ele deixa de existir: não
    /// conta na lista, e o que sobrou do texto se junta ao parágrafo seguinte.
    fn deleted_paragraph(&mut self, properties: Properties, is_live: bool, mut inlines: Vec<Inline>, flow: &mut Flow) {
        if is_live || !flow.carried.is_empty() {
            if is_live && flow.carried_item.is_none() {
                flow.carried_item = properties.listed;
            }
            flow.carried.append(&mut inlines);
        } else if !inlines.is_empty() {
            flow.push(Block::Paragraph(Paragraph {
                role: Role::Body,
                marker: None,
                align: properties.align,
                inlines,
            }));
        }
    }

    fn properties(&self, paragraph: Node<'_, '_>) -> Properties {
        let Definitions { styles, numbering, .. } = self.definitions;
        let node = child(paragraph, "pPr");
        let style_id = node.and_then(|node| child_attr(node, "pStyle", "val"));
        let style = styles.paragraph(style_id);
        let own = node.map(NumberingRef::read).unwrap_or_default();
        let mark = node.and_then(|node| child(node, "rPr"));
        let has_mark = |names: [&str; 2]| mark.is_some_and(|mark| names.iter().any(|name| child(mark, name).is_some()));
        // O `w:numId` 0 desliga a lista que o estilo pediria.
        let num_id = own
            .num_id
            .clone()
            .or_else(|| style.num_id.clone())
            .filter(|id| &**id != "0" && (self.definitions.numbering_lost || numbering.contains(id)));
        let listed = num_id.map(|num_id| {
            let (level, certain) = numbering.level(&own, style, style_id);
            Listed { num_id, level, certain }
        });
        Properties {
            heading: node
                .and_then(outline_level)
                .or(style.heading)
                .filter(|level| *level > 0),
            align: node.and_then(alignment).or(style.align).unwrap_or_default(),
            listed,
            mark: styles.run(mark, &style.run),
            run: style.run.clone(),
            is_mark_deleted: has_mark(["del", "moveFrom"]),
            is_mark_inserted: has_mark(["ins", "moveTo"]),
            ends_section: node.is_some_and(|node| child(node, "sectPr").is_some()),
        }
    }

    /// Conta o item e devolve o marcador dele.
    fn marker(&mut self, listed: &Listed, mark: &RunProps) -> Option<Marker> {
        let numbering = &self.definitions.numbering;
        let is_shared = self.is_shared(&listed.num_id);
        let counters = self.stories.last_mut()?;
        let numbered = if listed.certain {
            counters.advance(numbering, &listed.num_id, listed.level, mark)
        } else {
            counters.blur_all(numbering, &listed.num_id, listed.level);
            Numbered::Unknown
        };
        if is_shared && numbered != Numbered::Plain {
            return self.sink.marker(&Numbered::Unknown);
        }
        self.sink.marker(&numbered)
    }

    /// Se a lista aparece em mais de um dos textos que o Word numera à parte. No corpo a
    /// contagem é uma só; numa caixa ou nota que divide a lista com outro texto, há editor
    /// que continua a contagem e editor que recomeça.
    fn is_shared(&self, num_id: &str) -> bool {
        let Some((_, outer)) = self.stories.split_last().filter(|(_, outer)| !outer.is_empty()) else {
            return false;
        };
        let Some(source) = self.definitions.numbering.source_of(num_id) else {
            return false;
        };
        self.used_elsewhere.contains(source) || outer.iter().any(|counters| counters.has_used(source))
    }

    /// Conta um item cujo número não se sabe.
    fn unsure(&mut self, listed: &Listed) -> Marker {
        self.blur(listed);
        self.sink.unknown_number()
    }

    fn blur(&mut self, listed: &Listed) {
        if let Some(counters) = self.stories.last_mut() {
            counters.blur(&self.definitions.numbering, &listed.num_id, listed.level);
        }
    }

    /// A posição da nota `id`, que entra na fila de leitura na primeira citação. `mark` é o
    /// símbolo que o autor escolheu no lugar do número.
    pub fn cite(&mut self, kind: FootnoteKind, id: &str, mark: Option<String>, at: Place) -> usize {
        if let Some(index) = self.by_note.get(&(kind, id.to_owned())) {
            return *index;
        }
        let label = match mark {
            Some(mark) => Some(mark),
            // A nota excluída não conta na numeração das outras.
            None if at.is_deleted() => None,
            None => self.sections.next_note(kind),
        };
        let index = self.cited.len();
        self.by_note.insert((kind, id.to_owned()), index);
        self.cited.push(Citation {
            kind,
            id: id.to_owned(),
            label,
        });
        index
    }
}

fn plain_paragraph(inlines: Vec<Inline>) -> Block {
    Block::Paragraph(Paragraph {
        role: Role::Body,
        marker: None,
        align: Align::Start,
        inlines,
    })
}

const fn role(properties: &Properties) -> Role {
    match (properties.heading, &properties.listed) {
        (Some(level), _) => Role::Heading(level),
        (None, Some(listed)) => Role::ListItem(listed.level),
        (None, None) => Role::Body,
    }
}
