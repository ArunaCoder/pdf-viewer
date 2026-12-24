//! A travessia do texto: blocos, listas e parágrafos.

use std::collections::{HashMap, HashSet};
use std::rc::Rc;

use roxmltree::Node;

use super::inlines::GRAPHICS;
use super::lists::{Counts, Lists};
use super::pages::{MasterPages, RegionKind};
use super::styles::{ParagraphStyle, Styles};
use crate::archive::Archive;
use crate::numbering::Numbered;
use crate::sink::{Sink, has_content};
use crate::xml::{attr, child, elements, is, number_attr};
use crate::{Align, Block, Footnote, Inline, Limits, MarkerGap, Omission, PageRegion, Paragraph, Role};

/// Quantas páginas-mestras do texto são lembradas; os cabeçalhos mostrados são menos.
const MAX_MASTERS: usize = 64;

/// Onde a travessia está.
#[derive(Debug, Clone, Copy, Default)]
pub struct Place {
    pub depth: usize,
    /// Num trecho que o editor não mostra: o texto é lido só para contar os itens de lista.
    pub hidden: bool,
    /// Dentro do conteúdo de uma exclusão registrada.
    pub deleted: bool,
}

impl Place {
    pub const fn deeper(self) -> Self {
        Self {
            depth: self.depth + 1,
            ..self
        }
    }

    pub const fn hidden(self) -> Self {
        Self { hidden: true, ..self }
    }

    pub const fn deleted(self) -> Self {
        Self { deleted: true, ..self }
    }
}

/// Uma lista em leitura.
struct ListContext {
    /// A posição dela em [`Lists`].
    index: usize,
    style: Option<Rc<str>>,
    level: usize,
    /// Se ela continua a contagem de antes, em vez de começar.
    is_continued: bool,
}

/// O lugar de um parágrafo num item de lista.
struct ListItem<'c, 'd> {
    context: &'c ListContext,
    /// O estilo que numera o item.
    style: Option<Rc<str>>,
    /// O número que o item pede.
    start: Option<u32>,
    /// O marcador que o editor gravou junto.
    saved: Option<&'d str>,
}

/// De onde vem o número de um parágrafo.
enum Numbering<'c, 'd> {
    /// Fora de lista: só um título é numerado, pela estrutura de tópicos.
    Outline,
    /// O primeiro parágrafo de um item.
    Item(ListItem<'c, 'd>),
    /// Outro parágrafo do item, sem número próprio.
    Continuation(usize),
    /// O marcador existe, mas não se sabe qual é.
    Unknown,
}

pub struct Reader<'s, 'a, 'd, 'i> {
    pub archive: &'s mut Archive<'a>,
    pub sink: Sink,
    pub styles: &'s Styles,
    /// As pastas dos objetos embutidos que são equações.
    pub formulas: &'s HashSet<String>,
    pub lists: Lists,
    /// Os contadores dos títulos.
    outline: Counts,
    /// As caixas de texto já lidas, à espera do fim do parágrafo que as ancora.
    pub boxes: Vec<Block>,
    pub footnotes: Vec<Footnote>,
    /// O conteúdo das exclusões registradas, até ser mostrado no lugar delas.
    pub deletions: HashMap<&'d str, Node<'d, 'i>>,
    pub insertions: HashSet<&'d str>,
    /// As inclusões abertas no ponto da leitura.
    pub inserting: HashSet<&'d str>,
    /// Quantos trechos ocultos foram pulados.
    pub skipped_hidden: usize,
    /// Se o texto é de cabeçalho ou rodapé, onde o número de página gravado não vale.
    pub paged: bool,
    /// As páginas-mestras que os parágrafos pedem, na ordem.
    masters: Vec<Rc<str>>,
    /// Se o corpo começa sem pedir página-mestra: vale a padrão.
    uses_default_master: Option<bool>,
}

impl<'s, 'a, 'd, 'i> Reader<'s, 'a, 'd, 'i> {
    pub fn new(archive: &'s mut Archive<'a>, sink: Sink, styles: &'s Styles, formulas: &'s HashSet<String>) -> Self {
        Self {
            archive,
            sink,
            styles,
            formulas,
            lists: Lists::default(),
            outline: Counts::default(),
            boxes: Vec::new(),
            footnotes: Vec::new(),
            deletions: HashMap::new(),
            insertions: HashSet::new(),
            inserting: HashSet::new(),
            skipped_hidden: 0,
            paged: false,
            masters: Vec::new(),
            uses_default_master: None,
        }
    }

    /// O corpo do documento.
    pub fn body(&mut self, body: Node<'d, 'i>) -> Vec<Block> {
        if let Some(changes) = child(body, "tracked-changes") {
            self.read_changes(changes);
        }
        self.blocks(body, Place::default())
    }

    fn read_changes(&mut self, changes: Node<'d, 'i>) {
        for region in elements(changes) {
            let Some(id) = attr(region, "id") else {
                continue;
            };
            if let Some(deletion) = child(region, "deletion") {
                self.deletions.insert(id, deletion);
            } else if child(region, "insertion").is_some() {
                self.insertions.insert(id);
            }
        }
        self.sink.notes.tracked_changes = !self.deletions.is_empty() || !self.insertions.is_empty();
    }

    /// Os cabeçalhos ou rodapés das páginas-mestras que o texto usa.
    pub fn page_regions(
        &mut self,
        kind: RegionKind,
        masters: &MasterPages<'d, 'i>,
        styles: &'s Styles,
        limits: &Limits,
    ) -> Vec<PageRegion> {
        self.styles = styles;
        self.paged = true;
        let mut regions: Vec<PageRegion> = Vec::new();
        let sources = masters.regions(kind, self.uses_default_master.unwrap_or(true), &self.masters);
        for (index, (scope, node)) in sources.into_iter().enumerate() {
            if index >= limits.max_page_regions || self.sink.is_exhausted() {
                self.sink.notes.truncated = true;
                break;
            }
            let blocks = self.story(|reader| reader.blocks(node, Place::default()));
            if has_content(&blocks) && !regions.iter().any(|region| region.blocks == blocks) {
                regions.push(PageRegion { scope, blocks });
            }
        }
        regions
    }

    /// Lê um texto à parte: uma caixa, uma nota, um cabeçalho.
    pub fn story<T>(&mut self, read: impl FnOnce(&mut Self) -> T) -> T {
        let boxes = std::mem::take(&mut self.boxes);
        let outer = self.lists.enter();
        let result = read(self);
        self.lists.leave(outer);
        self.boxes = boxes;
        result
    }

    pub fn blocks(&mut self, container: Node<'d, 'i>, at: Place) -> Vec<Block> {
        let mut out = Vec::new();
        self.blocks_into(container, at, &mut out);
        out
    }

    fn blocks_into(&mut self, container: Node<'d, 'i>, at: Place, out: &mut Vec<Block>) {
        if !self.sink.descend(at.depth) {
            return;
        }
        for node in elements(container) {
            if self.sink.is_exhausted() {
                return;
            }
            self.block(node, at, out);
        }
    }

    fn block(&mut self, node: Node<'d, 'i>, at: Place, out: &mut Vec<Block>) {
        match node.tag_name().name() {
            "p" | "h" => self.paragraph(node, &Numbering::Outline, at, out),
            "list" => self.list(node, None, at.deeper(), out),
            "numbered-paragraph" => {
                for paragraph in elements(node).filter(is_paragraph) {
                    self.paragraph(paragraph, &Numbering::Unknown, at, out);
                }
            }
            "table" => self.table(node, at, out),
            // Os campos de formulário aparecem onde o texto os ancora; aqui é só a definição.
            "tracked-changes" | "forms" => {}
            "section" => self.section(node, at, out),
            // O desenho ancorado na página, e as marcas de revisão entre parágrafos.
            "a" | "annotation" | "change" | "change-start" | "change-end" => self.loose_inline(node, at, out),
            name if GRAPHICS.contains(&name) => self.loose_inline(node, at, out),
            _ => self.blocks_into(node, at.deeper(), out),
        }
    }

    /// Uma seção: a oculta é lida só pela contagem das listas, e avisada.
    fn section(&mut self, node: Node<'d, 'i>, at: Place, out: &mut Vec<Block>) {
        let is_hidden = attr(node, "display") == Some("none") || attr(node, "is-hidden") == Some("true");
        if !is_hidden {
            self.blocks_into(node, at.deeper(), out);
            return;
        }
        let blocks = self.blocks(node, at.deeper().hidden());
        self.count_hidden(&blocks);
    }

    pub fn count_hidden(&mut self, blocks: &[Block]) {
        if has_content(blocks) {
            self.sink.count(Omission::HiddenText);
        }
    }

    /// Um elemento de texto fora de parágrafo.
    fn loose_inline(&mut self, node: Node<'d, 'i>, at: Place, out: &mut Vec<Block>) {
        let mut inlines = Vec::new();
        self.inline(node, self.styles.paragraph(None).text, at, &mut inlines);
        if !inlines.is_empty() && self.sink.take_block() {
            out.push(Block::Paragraph(Paragraph {
                role: Role::Body,
                marker: None,
                align: Align::Start,
                inlines,
            }));
        }
        out.append(&mut self.boxes);
    }

    /// Uma lista. `parent` é a que a contém, e dá o estilo à que não declara o próprio.
    fn list(&mut self, list: Node<'d, 'i>, parent: Option<&ListContext>, at: Place, out: &mut Vec<Block>) {
        if !self.sink.descend(at.depth) {
            return;
        }
        let own_style = attr(list, "style-name").map(Rc::from);
        let context = if let Some(parent) = parent {
            let level = parent.level + 1;
            let is_continued = parent.is_continued || attr(list, "continue-numbering") == Some("true");
            if !is_continued && let Some(counts) = self.lists.counts(parent.index) {
                counts.restart_from(level);
            }
            ListContext {
                index: parent.index,
                style: own_style.or_else(|| parent.style.clone()),
                level,
                is_continued,
            }
        } else {
            let opened = self.lists.open(list, own_style.as_ref());
            ListContext {
                index: opened.index,
                style: own_style,
                level: 0,
                is_continued: opened.is_continued,
            }
        };
        let mut is_first = true;
        for item in elements(list) {
            if is(item, "list-item") || is(item, "list-header") {
                self.list_item(item, &context, is_first, at.deeper(), out);
                is_first &= is(item, "list-header");
            }
        }
    }

    fn list_item(
        &mut self,
        item: Node<'d, 'i>,
        context: &ListContext,
        is_first: bool,
        at: Place,
        out: &mut Vec<Block>,
    ) {
        let style = attr(item, "style-override")
            .map(Rc::from)
            .or_else(|| context.style.clone());
        let is_header = is(item, "list-header");
        let mut content = elements(item).filter(|node| !is(*node, "number") && !is(*node, "soft-page-break"));
        let is_numbered = !is_header && content.next().is_some_and(|node| is_paragraph(&node));
        // Um item sem texto próprio, só com a lista de dentro. É como o editor retoma uma
        // lista já num nível fundo; em outro lugar, a norma conta o item e o editor não.
        let resumes = context.is_continued && is_first;
        if !is_numbered && !is_header {
            self.skip_item(context, style.as_deref(), resumes);
        }
        let inner = ListContext {
            index: context.index,
            style: context.style.clone(),
            level: context.level,
            is_continued: !is_numbered && resumes,
        };
        let mut numbering = if is_numbered {
            Numbering::Item(ListItem {
                context,
                style,
                start: number_attr(item, "start-value"),
                saved: child(item, "number").and_then(|number| number.text()),
            })
        } else {
            Numbering::Continuation(context.level)
        };
        for node in elements(item) {
            if self.sink.is_exhausted() {
                return;
            }
            match node.tag_name().name() {
                "p" | "h" => {
                    self.paragraph(node, &numbering, at, out);
                    numbering = Numbering::Continuation(context.level);
                }
                "list" => self.list(node, Some(&inner), at.deeper(), out),
                _ => self.block(node, at, out),
            }
        }
    }

    /// Passa por um item sem número próprio.
    fn skip_item(&mut self, context: &ListContext, style: Option<&str>, resumes: bool) {
        let style = style.and_then(|style| self.styles.list(style));
        let Some(counts) = self.lists.counts(context.index) else {
            return;
        };
        let is_new = !counts.has_started(context.level);
        counts.imply_above(style, context.level + 1);
        if !is_new && !resumes {
            counts.blur(context.level);
        }
    }

    fn paragraph(&mut self, node: Node<'d, 'i>, numbering: &Numbering<'_, 'd>, at: Place, out: &mut Vec<Block>) {
        if !self.sink.take_block() {
            return;
        }
        let styles = self.styles;
        let style = styles.paragraph(attr(node, "style-name"));
        self.note_master(style.master.as_ref());
        let hidden_before = self.skipped_hidden;
        let first_box = self.boxes.len();
        let mut inlines = Vec::new();
        self.inlines(node, style.text, at.deeper(), &mut inlines);
        trim_end(&mut inlines);
        let mut boxes = self.boxes.split_off(first_box);
        let is_flagged =
            elements(node).any(|field| is(field, "hidden-paragraph") && attr(field, "is-hidden") == Some("true"));
        let is_unseen = inlines.is_empty() && boxes.is_empty() && self.skipped_hidden > hidden_before;
        let is_hidden = at.hidden || is_flagged || is_unseen;

        let numbered = self.number(node, style, numbering, is_hidden);
        if is_flagged && !at.hidden {
            self.sink.count(Omission::HiddenText);
        }
        if is_hidden && !at.hidden {
            return;
        }
        let marker = if at.hidden { None } else { self.sink.marker(&numbered) };
        out.push(Block::Paragraph(Paragraph {
            role: role(heading(node, style), numbering),
            marker,
            align: style.align.unwrap_or_default(),
            inlines,
        }));
        out.append(&mut boxes);
    }

    fn note_master(&mut self, master: Option<&Rc<str>>) {
        if !self.lists.in_body() {
            return;
        }
        let master = master.filter(|name| !name.is_empty());
        self.uses_default_master.get_or_insert(master.is_none());
        if self.masters.len() < MAX_MASTERS
            && let Some(master) = master.filter(|name| !self.masters.contains(name))
        {
            self.masters.push(Rc::clone(master));
        }
    }

    /// Conta o parágrafo na numeração dele e devolve o marcador.
    fn number(
        &mut self,
        node: Node<'_, '_>,
        style: &ParagraphStyle,
        numbering: &Numbering<'_, '_>,
        is_hidden: bool,
    ) -> Numbered {
        let own = child(node, "number").and_then(|number| number.text());
        let (numbered, saved) = match numbering {
            Numbering::Outline => (self.outline_number(node, style, is_hidden), own),
            Numbering::Item(item) => (self.item_number(item, style, is_hidden), own.or(item.saved)),
            Numbering::Unknown => (Numbered::Unknown, own),
            Numbering::Continuation(_) => (Numbered::Plain, None),
        };
        match saved.map(str::trim).filter(|saved| !saved.is_empty()) {
            None => numbered,
            Some(saved) => match numbered {
                // O número gravado é o que o autor viu; se a conta não chega nele, um dos
                // dois está errado, e não há como saber qual.
                Numbered::Label(text, _) if text.trim() != saved => Numbered::Unknown,
                Numbered::Label(..) => numbered,
                Numbered::Plain | Numbered::Unknown => Numbered::Label(saved.to_owned(), MarkerGap::Tab),
            },
        }
    }

    /// O número de um título pela estrutura de tópicos do documento.
    fn outline_number(&mut self, node: Node<'_, '_>, style: &ParagraphStyle, is_hidden: bool) -> Numbered {
        // O estilo com lista própria — mesmo vazia — sai da estrutura de tópicos.
        let is_out = style.list.is_some() || attr(node, "is-list-header") == Some("true");
        let index = heading(node, style).and_then(|level| usize::from(level).checked_sub(1));
        let (Some(outline), Some(index), false) = (&self.styles.outline, index, is_out) else {
            return Numbered::Plain;
        };
        let is_title = is(node, "h");
        if !is_title && !outline.numbers(index) {
            return Numbered::Plain;
        }
        if !self.lists.in_body() {
            return if outline.numbers(index) {
                Numbered::Unknown
            } else {
                Numbered::Plain
            };
        }
        let restarts = attr(node, "restart-numbering") == Some("true");
        let start = number_attr(node, "start-value");
        let numbered = self
            .outline
            .advance(outline, index, start.filter(|_| restarts), self.styles);
        // O recomeço sem número, o número sem recomeço e o parágrafo comum com estilo de
        // título: a norma e o editor contam diferente.
        if is_hidden || !is_title || restarts != start.is_some() {
            self.outline.blur(index);
            return if numbered == Numbered::Plain {
                numbered
            } else {
                Numbered::Unknown
            };
        }
        numbered
    }

    fn item_number(&mut self, item: &ListItem<'_, '_>, style: &ParagraphStyle, is_hidden: bool) -> Numbered {
        let level = item.context.level;
        let list = item.style.as_deref().and_then(|name| self.styles.list(name));
        let Some(list) = list else {
            // Sem estilo de lista, a norma manda usar o do parágrafo, e o editor não usa.
            let own = style.list.as_deref().and_then(|name| self.styles.list(name));
            let is_doubtful = item.style.is_none() && own.is_some_and(|own| own.numbers(level));
            return if is_doubtful {
                Numbered::Unknown
            } else {
                Numbered::Label("•".to_owned(), MarkerGap::Tab)
            };
        };
        let Some(counts) = self.lists.counts(item.context.index) else {
            return Numbered::Unknown;
        };
        let numbered = counts.advance(list, level, item.start, self.styles);
        if is_hidden {
            counts.blur(level);
        }
        numbered
    }
}

fn is_paragraph(node: &Node<'_, '_>) -> bool {
    is(*node, "p") || is(*node, "h")
}

/// Tira o espaço do fim do parágrafo, que o ODF também descarta.
fn trim_end(inlines: &mut Vec<Inline>) {
    if let Some(Inline::Text { text, .. }) = inlines.last_mut() {
        text.truncate(text.trim_end_matches(' ').len());
        if text.is_empty() {
            inlines.pop();
        }
    }
}

/// O nível de título do parágrafo, de 1 a 10: o do próprio `text:h` ou o do estilo.
fn heading(node: Node<'_, '_>, style: &ParagraphStyle) -> Option<u8> {
    if is(node, "h") {
        let level = attr(node, "outline-level").and_then(|level| level.parse().ok());
        return Some(level.unwrap_or(1).clamp(1, 10));
    }
    style.outline.filter(|level| *level > 0)
}

fn role(heading: Option<u8>, numbering: &Numbering<'_, '_>) -> Role {
    if let Some(level) = heading {
        return Role::Heading(level.min(6));
    }
    match numbering {
        Numbering::Outline => Role::Body,
        Numbering::Item(ListItem {
            context: ListContext { level, .. },
            ..
        })
        | Numbering::Continuation(level) => Role::ListItem(u8::try_from(*level).unwrap_or(u8::MAX)),
        Numbering::Unknown => Role::ListItem(0),
    }
}
