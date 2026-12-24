//! As seções do documento: cabeçalho, rodapé e a numeração das notas, que mudam de uma
//! para a outra.

use std::collections::{HashMap, HashSet};
use std::rc::Rc;

use roxmltree::{Document, Node};

use super::reader::Part;
use super::{Source, toggle_on};
use crate::numbering::NumberFormat;
use crate::xml::{attr, child, child_attr, elements, is, number_attr};
use crate::{FootnoteKind, PageScope};

/// Quando a numeração das notas recomeça.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Restart {
    Never,
    Section,
    /// A cada página, que a prévia não tem.
    Page,
}

/// Como um tipo de nota é numerado; `None` é o que fica para a configuração do documento.
#[derive(Debug, Clone, Copy, Default)]
struct NoteStyle {
    format: Option<NumberFormat>,
    start: Option<u32>,
    restart: Option<Restart>,
}

impl NoteStyle {
    /// O estilo do filho `element` (`w:footnotePr`, `w:endnotePr`) de `parent`.
    fn read(parent: Node<'_, '_>, element: &str) -> Self {
        let Some(node) = child(parent, element) else {
            return Self::default();
        };
        Self {
            format: child(node, "numFmt")
                .map(|format| NumberFormat::from_word(attr(format, "val").unwrap_or_default(), attr(format, "format"))),
            start: child(node, "numStart").and_then(|start| number_attr(start, "val")),
            restart: child_attr(node, "numRestart", "val").map(|value| match value {
                "eachSect" => Restart::Section,
                "eachPage" => Restart::Page,
                _ => Restart::Never,
            }),
        }
    }

    fn or(self, below: Self) -> Self {
        Self {
            format: self.format.or(below.format),
            start: self.start.or(below.start),
            restart: self.restart.or(below.restart),
        }
    }
}

/// As configurações do `settings.xml` que a prévia usa.
#[derive(Default)]
pub struct Settings {
    even_pages_differ: bool,
    footnotes: NoteStyle,
    endnotes: NoteStyle,
}

impl Settings {
    pub fn read(root: Node<'_, '_>) -> Self {
        Self {
            even_pages_differ: child(root, "evenAndOddHeaders").is_some_and(toggle_on),
            footnotes: NoteStyle::read(root, "footnotePr"),
            endnotes: NoteStyle::read(root, "endnotePr"),
        }
    }
}

/// Um cabeçalho ou um rodapé.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RegionKind {
    Header,
    Footer,
}

/// A citação de um cabeçalho ou rodapé: em que páginas aparece e o `r:id` da parte.
type RegionRef = (PageScope, String);

struct Section {
    headers: Vec<RegionRef>,
    footers: Vec<RegionRef>,
    first_page_differs: bool,
    footnotes: NoteStyle,
    endnotes: NoteStyle,
}

impl Section {
    fn read(properties: Node<'_, '_>) -> Self {
        Self {
            headers: region_refs(properties, "headerReference"),
            footers: region_refs(properties, "footerReference"),
            first_page_differs: child(properties, "titlePg").is_some_and(toggle_on),
            footnotes: NoteStyle::read(properties, "footnotePr"),
            endnotes: NoteStyle::read(properties, "endnotePr"),
        }
    }
}

fn region_refs(properties: Node<'_, '_>, element: &str) -> Vec<RegionRef> {
    elements(properties)
        .filter(|node| is(*node, element))
        .filter_map(|node| {
            let scope = match attr(node, "type") {
                Some("first") => PageScope::First,
                Some("even") => PageScope::Even,
                _ => PageScope::All,
            };
            Some((scope, attr(node, "id")?.to_owned()))
        })
        .collect()
}

/// As seções, na ordem do documento, e a posição da leitura entre elas.
pub struct Sections {
    all: Vec<Section>,
    current: usize,
    even_pages_differ: bool,
    footnotes: NoteCounter,
    endnotes: NoteCounter,
}

impl Sections {
    /// As seções de `body`. As propriedades de uma seção vêm no **último** parágrafo dela, e
    /// as da última, no fim do corpo.
    pub fn read(body: Node<'_, '_>, settings: &Settings) -> Self {
        let all = body
            .descendants()
            .filter(|node| is(*node, "sectPr"))
            .filter(|node| {
                node.parent_element()
                    .is_some_and(|parent| parent == body || is(parent, "pPr"))
            })
            .map(Section::read)
            .collect();
        Self {
            all,
            current: 0,
            even_pages_differ: settings.even_pages_differ,
            footnotes: NoteCounter::new(settings.footnotes, NumberFormat::Decimal),
            endnotes: NoteCounter::new(settings.endnotes, NumberFormat::LowerRoman),
        }
    }

    /// A leitura passou do fim de uma seção.
    pub const fn advance(&mut self) {
        self.current += 1;
    }

    /// O número da próxima nota do tipo `kind`; `None` quando ele depende da página.
    pub fn next_note(&mut self, kind: FootnoteKind) -> Option<String> {
        let section = self.all.get(self.current);
        let (counter, own) = match kind {
            FootnoteKind::Footnote => (&mut self.footnotes, section.map(|section| section.footnotes)),
            FootnoteKind::Endnote => (&mut self.endnotes, section.map(|section| section.endnotes)),
        };
        counter.advance(self.current, own.unwrap_or_default())
    }

    /// Os cabeçalhos ou rodapés que alguma página usa, sem repetir a parte. Uma seção sem o
    /// próprio usa o da anterior; o da primeira página e o das pares só valem onde são
    /// ligados.
    pub fn regions(&self, kind: RegionKind) -> Vec<RegionRef> {
        let mut inherited: HashMap<PageScope, &str> = HashMap::new();
        let mut used: Vec<RegionRef> = Vec::new();
        let mut known = HashSet::new();
        for section in &self.all {
            let own = match kind {
                RegionKind::Header => &section.headers,
                RegionKind::Footer => &section.footers,
            };
            inherited.extend(own.iter().map(|(scope, id)| (*scope, id.as_str())));
            let scopes = [
                (PageScope::First, section.first_page_differs),
                (PageScope::All, true),
                (PageScope::Even, self.even_pages_differ),
            ];
            for (scope, _) in scopes.into_iter().filter(|(_, is_used)| *is_used) {
                if let Some(id) = inherited.get(&scope)
                    && known.insert(*id)
                {
                    used.push((scope, (*id).to_owned()));
                }
            }
        }
        used
    }
}

/// O contador de um tipo de nota.
struct NoteCounter {
    settings: NoteStyle,
    default_format: NumberFormat,
    last: Option<u32>,
    section: usize,
    certain: bool,
}

impl NoteCounter {
    const fn new(settings: NoteStyle, default_format: NumberFormat) -> Self {
        Self {
            settings,
            default_format,
            last: None,
            section: 0,
            certain: true,
        }
    }

    fn advance(&mut self, section: usize, own: NoteStyle) -> Option<String> {
        let style = own.or(self.settings);
        let start = style.start.unwrap_or(1);
        let is_new_section = std::mem::replace(&mut self.section, section) != section;
        let next = self.last.map_or(start, |last| last.saturating_add(1));
        let number = match style.restart.unwrap_or(Restart::Never) {
            Restart::Page => {
                self.certain = self.last.is_none();
                next
            }
            Restart::Section if is_new_section => {
                self.certain = true;
                start
            }
            Restart::Never if is_new_section && own.start.is_some_and(|start| start != next) => {
                // Contagem contínua com começo próprio no meio do documento: as duas ordens
                // se contradizem.
                self.certain = false;
                next
            }
            Restart::Never | Restart::Section => next,
        };
        self.last = Some(number);
        let format = style.format.unwrap_or(self.default_format);
        self.certain.then(|| format.render(number, None)).flatten()
    }
}

/// Uma parte de notas: cada nota pelo `w:id`, e as relações e os campos dela.
#[derive(Default)]
pub struct NotePart<'d, 'i> {
    notes: HashMap<&'d str, Node<'d, 'i>>,
    pub part: Part,
}

impl<'d, 'i> NotePart<'d, 'i> {
    pub fn read(document: Option<&'d Document<'i>>, source: Option<&Source>) -> Self {
        let (Some(document), Some(source)) = (document, source) else {
            return Self::default();
        };
        let root = document.root_element();
        Self {
            notes: elements(root)
                .filter_map(|note| Some((attr(note, "id")?, note)))
                .collect(),
            part: Part::read(root, Rc::clone(&source.rels), false),
        }
    }

    pub fn note(&self, id: &str) -> Option<Node<'d, 'i>> {
        self.notes.get(id).copied()
    }
}
