//! O `.odt`: o pacote `OpenDocument` Texto (ISO/IEC 26300), lido do `content.xml`, com os
//! estilos, cabeçalhos e rodapés do `styles.xml`.
//!
//! No ODF, a formatação direta — o negrito aplicado a uma palavra — é um estilo automático
//! (`T1`, `P2`) que o trecho cita pelo nome; por isso as marcas saem da resolução de estilos,
//! e não de atributos do trecho.

mod inlines;
mod lists;
mod pages;
mod reader;
mod styles;
mod tables;

use std::collections::HashSet;

use roxmltree::{Document, Node};

use crate::archive::Archive;
use crate::sink::{Parts, Sink};
use crate::xml::{attr, child, elements, is, parse};
use crate::{Format, Limits, Omission, Preview, PreviewError};
use pages::{MasterPages, RegionKind};
use reader::Reader;
use styles::Styles;

/// O `mimetype` de um documento e de um modelo de texto.
const ODT_TYPES: &[&str] = &[
    "application/vnd.oasis.opendocument.text",
    "application/vnd.oasis.opendocument.text-template",
];

/// O tipo, no manifesto, de uma equação embutida.
const FORMULA_TYPE: &str = "application/vnd.oasis.opendocument.formula";

/// Se o pacote é um `.odt`, pelo `mimetype` que o ODF manda gravar.
pub fn is_odt(archive: &mut Archive<'_>) -> Result<bool, PreviewError> {
    match archive.read("mimetype", 256) {
        Ok(Some(bytes)) => Ok(ODT_TYPES.iter().any(|kind| bytes.trim_ascii() == kind.as_bytes())),
        Ok(None) | Err(PreviewError::TooLarge { .. }) => Ok(false),
        Err(error) => Err(error),
    }
}

/// A prévia do `.odt` aberto em `archive`.
pub fn read(archive: &mut Archive<'_>, limits: &Limits) -> Result<Preview, PreviewError> {
    let manifest = Manifest::read(archive, limits);
    if manifest.is_encrypted {
        return Err(PreviewError::Encrypted);
    }
    let mut sink = Sink::new(limits);
    sink.notes.has_macros = archive.lowercase_names().any(is_macro_entry);

    // Os estilos não impedem a leitura do texto, mas levam junto a numeração dos títulos, o
    // cabeçalho e o rodapé: a falha é avisada.
    let styles_text = archive.read_text("styles.xml");
    let mut is_lost = styles_text.is_err();
    let styles_text = styles_text.ok().flatten().unwrap_or_default();
    let styles_xml = parse(&styles_text, "styles.xml", limits).ok();
    is_lost |= styles_xml.is_none() && !styles_text.is_empty();
    if is_lost {
        sink.count(Omission::Styles);
    }
    let styles_root = styles_xml.as_ref().map(Document::root_element);

    let text = archive.read_text("content.xml")?.ok_or(PreviewError::NotADocument)?;
    let content = parse(&text, "content.xml", limits)?;
    let root = content.root_element();
    let body = child(root, "body")
        .and_then(|body| child(body, "text"))
        .ok_or(PreviewError::NotADocument)?;

    // O nome de um estilo automático pode se repetir nas duas partes; cada texto usa os da
    // parte onde está.
    let page_styles = Styles::read(styles_root, None, limits);
    let body_styles = Styles::read(styles_root, Some(root), limits);
    let masters = MasterPages::read(styles_root);
    let mut reader = Reader::new(archive, sink, &body_styles, &manifest.formulas);
    let blocks = reader.body(body);
    let headers = reader.page_regions(RegionKind::Header, &masters, &page_styles, limits);
    let footers = reader.page_regions(RegionKind::Footer, &masters, &page_styles, limits);
    let parts = Parts {
        headers,
        blocks,
        footers,
        footnotes: std::mem::take(&mut reader.footnotes),
    };
    Ok(reader.sink.finish(Format::Odt, parts))
}

/// O que a prévia usa do `META-INF/manifest.xml`.
#[derive(Default)]
struct Manifest {
    /// Se o `content.xml` é cifrado.
    is_encrypted: bool,
    /// As pastas dos objetos embutidos que são equações.
    formulas: HashSet<String>,
}

impl Manifest {
    fn read(archive: &mut Archive<'_>, limits: &Limits) -> Self {
        const PATH: &str = "META-INF/manifest.xml";
        let Some(text) = archive.read_text(PATH).ok().flatten() else {
            return Self::default();
        };
        let Ok(document) = parse(&text, PATH, limits) else {
            return Self::default();
        };
        let entries = || elements(document.root_element()).filter(|entry| is(*entry, "file-entry"));
        let path = |entry: Node<'_, '_>| attr(entry, "full-path").unwrap_or_default().to_owned();
        Self {
            is_encrypted: entries()
                .any(|entry| path(entry) == "content.xml" && child(entry, "encryption-data").is_some()),
            formulas: entries()
                .filter(|entry| attr(*entry, "media-type") == Some(FORMULA_TYPE))
                .map(|entry| path(entry).trim_end_matches('/').to_owned())
                .collect(),
        }
    }
}

/// Se a entrada, em minúsculas, é uma macro: um módulo de biblioteca Basic
/// (`Basic/Standard/Module1.xml`) ou um script (`Scripts/python/x.py`). O índice vazio
/// `Basic/script-lc.xml` não conta.
fn is_macro_entry(name: &str) -> bool {
    (name.starts_with("basic/") && name.matches('/').count() >= 2)
        || (name.starts_with("scripts/") && !name.ends_with('/'))
}
