//! O `.docx`: o pacote OPC do Word (ECMA-376), lido a partir da parte principal que o
//! próprio pacote declara.
//!
//! O caminho é o da especificação, não o nome de costume: `_rels/.rels` aponta a parte
//! principal, o `[Content_Types].xml` diz que ela é um documento do Word — e não uma
//! planilha ou apresentação, que usam o mesmo contêiner —, e as relações da parte levam a
//! estilos, numeração, notas, cabeçalhos e imagens.

mod fields;
mod lists;
mod package;
mod reader;
mod runs;
mod sections;
mod styles;
mod tables;

use std::rc::Rc;

use roxmltree::{Document, Node};

use crate::archive::Archive;
use crate::sink::{Parts, Sink};
use crate::xml::{attr, child, elements, is, parse};
use crate::{Format, Limits, Omission, Preview, PreviewError};
use lists::Numbering;
use package::{Relationships, content_type, main_part};
use reader::{Part, Reader};
use sections::{NotePart, RegionKind, Sections, Settings};
use styles::Styles;

/// O tipo da parte principal de um documento e de um modelo do Word.
const MAIN_TYPES: &[&str] = &[
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml",
];

/// O tipo da parte principal dos formatos com macro (`.docm`, `.dotm`), que chegam aqui com
/// o nome trocado para `.docx`.
const MACRO_TYPES: &[&str] = &[
    "application/vnd.ms-word.document.macroEnabled.main+xml",
    "application/vnd.ms-word.template.macroEnabledTemplate.main+xml",
];

/// A prévia do `.docx` aberto em `archive`.
pub fn read(archive: &mut Archive<'_>, limits: &Limits) -> Result<Preview, PreviewError> {
    let main = main_part(archive, limits)?.ok_or(PreviewError::NotADocument)?;
    let macro_type = match content_type(archive, &main, limits)?.as_deref() {
        Some(kind) if MAIN_TYPES.contains(&kind) => false,
        Some(kind) if MACRO_TYPES.contains(&kind) => true,
        _ => return Err(PreviewError::NotADocument),
    };
    let mut sink = Sink::new(limits);
    sink.notes.has_macros = macro_type || archive.lowercase_names().any(|name| name.ends_with("vbaproject.bin"));
    let rels = Rc::new(Relationships::read(archive, &main, limits)?);
    let definitions = Definitions::read(archive, &rels, limits);
    if definitions.styles_lost {
        sink.count(Omission::Styles);
    }

    let text = archive.read_text(&main)?.ok_or(PreviewError::NotADocument)?;
    let document = parse(&text, &main, limits)?;
    let body = child(document.root_element(), "body").ok_or(PreviewError::NotADocument)?;

    // As notas são citadas do corpo e ficam em partes próprias. A que não se lê deixa a
    // chamada no texto e o aviso.
    let secondary = secondary_limits(limits);
    let mut open = |kind: &str| Source::read(archive, rels.target_of(kind)?, &secondary);
    let (footnotes, endnotes) = (open("footnotes"), open("endnotes"));
    let footnotes_xml = footnotes.as_ref().and_then(|source| source.parse(&secondary));
    let endnotes_xml = endnotes.as_ref().and_then(|source| source.parse(&secondary));
    let footnote_part = NotePart::read(footnotes_xml.as_ref(), footnotes.as_ref());
    let endnote_part = NotePart::read(endnotes_xml.as_ref(), endnotes.as_ref());

    let sections = Sections::read(body, &definitions.settings);
    let part = Part::read(body, Rc::clone(&rels), false);
    let mut reader = Reader::new(archive, sink, &definitions, sections, part);
    let blocks = reader.body(body);
    let footnotes = reader.footnotes(footnote_part, endnote_part);
    let headers = reader.page_regions(RegionKind::Header, &rels, &secondary);
    let footers = reader.page_regions(RegionKind::Footer, &rels, &secondary);
    let parts = Parts {
        headers,
        blocks,
        footers,
        footnotes,
    };
    Ok(reader.sink.finish(Format::Docx, parts))
}

/// Os tetos das partes que ficam abertas junto com a principal: a memória da árvore de XML
/// se soma à dela.
const fn secondary_limits(limits: &Limits) -> Limits {
    Limits {
        max_xml_nodes: limits.max_xml_nodes / 4,
        ..*limits
    }
}

/// O texto de uma parte e as relações dela.
struct Source {
    path: String,
    text: String,
    rels: Rc<Relationships>,
}

impl Source {
    /// A parte `path`; `None` quando ela não existe ou não se lê.
    fn read(archive: &mut Archive<'_>, path: &str, limits: &Limits) -> Option<Self> {
        let text = archive.read_text(path).ok().flatten()?;
        let rels = Relationships::read(archive, path, limits).unwrap_or_default();
        Some(Self {
            path: path.to_owned(),
            text,
            rels: Rc::new(rels),
        })
    }

    fn parse(&self, limits: &Limits) -> Option<Document<'_>> {
        parse(&self.text, &self.path, limits).ok()
    }
}

/// O que o documento define fora do texto: estilos, listas e configurações.
///
/// Uma parte danificada não impede a leitura do texto, mas o que ela levaria — um título, um
/// número de cláusula — não pode faltar calado; por isso a falha é lembrada.
struct Definitions {
    styles: Styles,
    styles_lost: bool,
    numbering: Numbering,
    numbering_lost: bool,
    settings: Settings,
}

impl Definitions {
    fn read(archive: &mut Archive<'_>, rels: &Relationships, limits: &Limits) -> Self {
        let mut open = |kind: &str| {
            let path = rels.target_of(kind);
            let text = path.and_then(|path| archive.read_text(path).ok().flatten());
            (path.unwrap_or_default().to_owned(), text)
        };
        let (styles_path, styles_text) = open("styles");
        let (numbering_path, numbering_text) = open("numbering");
        let (settings_path, settings_text) = open("settings");
        let styles =
            parse_part(styles_text.as_deref(), &styles_path, limits).map(|tree| Styles::read(tree.root_element()));
        let styles_lost = styles.is_none() && !styles_path.is_empty();
        let styles = styles.unwrap_or_default();
        let numbering = parse_part(numbering_text.as_deref(), &numbering_path, limits)
            .map(|tree| Numbering::read(tree.root_element(), &styles, limits.max_marker_chars));
        let settings = parse_part(settings_text.as_deref(), &settings_path, limits)
            .map(|tree| Settings::read(tree.root_element()));
        Self {
            styles_lost,
            numbering_lost: numbering.is_none() && !numbering_path.is_empty(),
            numbering: numbering.unwrap_or_default(),
            settings: settings.unwrap_or_default(),
            styles,
        }
    }
}

fn parse_part<'t>(text: Option<&'t str>, path: &str, limits: &Limits) -> Option<Document<'t>> {
    parse(text?, path, limits).ok()
}

/// Se a propriedade liga-desliga está ligada: `<w:b/>` liga, `<w:b w:val="0"/>` desliga.
fn toggle_on(node: Node<'_, '_>) -> bool {
    !matches!(attr(node, "val"), Some("0" | "false" | "off"))
}

/// O ramo do `mc:AlternateContent` que a prévia lê.
///
/// A regra é a do formato: a primeira escolha de vocabulário conhecido, ou o substituto. O
/// substituto também vale quando só ele tem texto ou imagem — é o caso do gráfico novo que
/// traz uma foto de si mesmo para quem não o desenha.
fn alternate<'a, 'i>(node: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    let choice = elements(node)
        .filter(|branch| is(*branch, "Choice"))
        .find(|branch| is_understood(*branch));
    match (choice, child(node, "Fallback")) {
        (Some(choice), Some(fallback)) if !is_readable(choice) && is_readable(fallback) => Some(fallback),
        (choice, fallback) => choice.or(fallback).or_else(|| child(node, "Choice")),
    }
}

/// Se os vocabulários que a escolha exige são os do Office.
fn is_understood(choice: Node<'_, '_>) -> bool {
    attr(choice, "Requires")
        .unwrap_or_default()
        .split_whitespace()
        .all(|prefix| {
            choice.lookup_namespace_uri(Some(prefix)).is_none_or(|uri| {
                uri.contains("schemas.microsoft.com/office/") || uri.contains("schemas.openxmlformats.org/")
            })
        })
}

fn is_readable(branch: Node<'_, '_>) -> bool {
    branch
        .descendants()
        .any(|node| is(node, "t") || is(node, "blip") || is(node, "imagedata"))
}
