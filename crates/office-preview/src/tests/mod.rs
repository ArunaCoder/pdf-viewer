//! A prévia contra documentos montados aqui mesmo — os comuns e os construídos para quebrar
//! as réguas.

mod docx;
mod docx_numbering;
mod hostile;
mod odt;
mod odt_numbering;
mod package;

use std::error::Error;
use std::io::{Cursor, Write as _};

use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

use crate::{Block, Inline, Limits, Marker, MarkerGap, Marks, Omission, Paragraph, Preview, PreviewError, Role, read};

type TestResult = Result<(), Box<dyn Error>>;

const PNG: &[u8] = b"\x89PNG\r\n\x1a\n resto da imagem";

const MAIN_TYPE: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";

const W_NAMESPACES: &str = r#"xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:futuro="urn:vocabulario-desconhecido""#;

const REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

const ODF_NAMESPACES: &str = r#"xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:loext="urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0" xmlns:xlink="http://www.w3.org/1999/xlink""#;

fn zip_of(entries: &[(&str, &[u8])]) -> Result<Vec<u8>, Box<dyn Error>> {
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    for (name, bytes) in entries {
        writer.start_file(*name, options)?;
        writer.write_all(bytes)?;
    }
    Ok(writer.finish()?.into_inner())
}

/// Um `.docx` com o corpo `body`, as relações `rels` da parte principal e as partes `extra`.
fn docx_typed(main_type: &str, body: &str, rels: &str, extra: &[(&str, &[u8])]) -> Result<Vec<u8>, Box<dyn Error>> {
    let types = format!(
        r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="{main_type}"/></Types>"#
    );
    let root_rels = format!(
        r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{REL}/officeDocument" Target="word/document.xml"/></Relationships>"#
    );
    let document = format!(r"<w:document {W_NAMESPACES}><w:body>{body}</w:body></w:document>");
    let document_rels = format!(
        r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{rels}</Relationships>"#
    );
    let mut entries: Vec<(&str, &[u8])> = vec![
        ("[Content_Types].xml", types.as_bytes()),
        ("_rels/.rels", root_rels.as_bytes()),
        ("word/document.xml", document.as_bytes()),
        ("word/_rels/document.xml.rels", document_rels.as_bytes()),
    ];
    entries.extend_from_slice(extra);
    zip_of(&entries)
}

fn docx(body: &str, rels: &str, extra: &[(&str, &[u8])]) -> Result<Vec<u8>, Box<dyn Error>> {
    docx_typed(MAIN_TYPE, body, rels, extra)
}

/// Uma parte do Word `name`, que é um arquivo e um tipo de relação, com raiz `root`.
fn docx_part(root: &str, content: &str) -> String {
    format!("<w:{root} {W_NAMESPACES}>{content}</w:{root}>")
}

/// Um `.docx` com as partes citadas do documento: `(tipo da relação, raiz, conteúdo)`. A
/// parte de tipo `styles` fica em `word/styles.xml` e tem o `r:id` `styles`.
fn docx_with(body: &str, parts: &[(&str, &str, &str)]) -> Result<Vec<u8>, Box<dyn Error>> {
    let rels = parts
        .iter()
        .map(|(kind, ..)| {
            let name = kind.trim_end_matches(char::is_numeric);
            format!(r#"<Relationship Id="{kind}" Type="{REL}/{name}" Target="{kind}.xml"/>"#)
        })
        .collect::<Vec<_>>()
        .concat();
    let files: Vec<(String, String)> = parts
        .iter()
        .map(|(kind, root, content)| (format!("word/{kind}.xml"), docx_part(root, content)))
        .collect();
    let extra: Vec<(&str, &[u8])> = files
        .iter()
        .map(|(name, content)| (name.as_str(), content.as_bytes()))
        .collect();
    docx(body, &rels, &extra)
}

/// Um parágrafo do Word com as propriedades `properties` e o texto `text`.
fn word_paragraph(properties: &str, text: &str) -> String {
    format!(r#"<w:p><w:pPr>{properties}</w:pPr><w:r><w:t xml:space="preserve">{text}</w:t></w:r></w:p>"#)
}

/// Um `.odt` com o corpo `body` em `office:text` e os estilos automáticos `automatic`.
fn odt(automatic: &str, body: &str, extra: &[(&str, &[u8])]) -> Result<Vec<u8>, Box<dyn Error>> {
    let content = format!(
        r"<office:document-content {ODF_NAMESPACES}><office:automatic-styles>{automatic}</office:automatic-styles><office:body><office:text>{body}</office:text></office:body></office:document-content>"
    );
    let mut entries: Vec<(&str, &[u8])> = vec![
        ("mimetype", b"application/vnd.oasis.opendocument.text"),
        ("content.xml", content.as_bytes()),
    ];
    entries.extend_from_slice(extra);
    zip_of(&entries)
}

/// Um `styles.xml` do ODF com os estilos comuns `common` e as páginas-mestras `masters`.
fn odt_styles(common: &str, masters: &str) -> String {
    format!(
        "<office:document-styles {ODF_NAMESPACES}><office:styles>{common}</office:styles><office:master-styles>{masters}</office:master-styles></office:document-styles>"
    )
}

fn preview(bytes: &[u8]) -> Result<Preview, PreviewError> {
    read(bytes, &Limits::default())
}

fn paragraphs(blocks: &[Block]) -> Vec<&Paragraph> {
    blocks
        .iter()
        .filter_map(|block| match block {
            Block::Paragraph(paragraph) => Some(paragraph),
            Block::Table(_) | Block::TextBox(_) => None,
        })
        .collect()
}

/// O texto do parágrafo como quem lê o vê: a quebra é `\n`, o que não é texto vem entre
/// colchetes, e os trechos incluído e excluído, em `+{…}` e `-{…}`.
fn plain(paragraph: &Paragraph) -> String {
    paragraph
        .inlines
        .iter()
        .map(|inline| match inline {
            Inline::Text { text, marks } => {
                let sign = [
                    (Marks::INSERTED, '+'),
                    (Marks::DELETED, '-'),
                    (Marks::SUPERSCRIPT, '^'),
                    (Marks::SUBSCRIPT, '_'),
                ]
                .into_iter()
                .find(|(mark, _)| marks.contains(*mark));
                sign.map_or_else(|| text.clone(), |(_, sign)| format!("{sign}{{{text}}}"))
            }
            Inline::Break => "\n".to_owned(),
            Inline::Image(index) => format!("[imagem {index}]"),
            Inline::Note(index) => format!("[nota {index}]"),
            Inline::PageNumber => "[página]".to_owned(),
            Inline::PageCount => "[páginas]".to_owned(),
            Inline::LinkTarget(address) => format!(" <{address}>"),
            Inline::Omitted(omission) => format!("[{omission:?}]"),
        })
        .collect()
}

/// O marcador como aparece, com `→` na tabulação que o segue; `?` é o número desconhecido.
fn marker(paragraph: &Paragraph) -> String {
    match &paragraph.marker {
        None => String::new(),
        Some(Marker::Unknown) => "? ".to_owned(),
        Some(Marker::Label { text, gap }) => match gap {
            MarkerGap::Tab => format!("{text}→"),
            MarkerGap::Space => format!("{text} "),
            MarkerGap::None => text.clone(),
        },
    }
}

/// Os blocos, uma linha para cada: o nível de título em `#`, a caixa de texto em `[…]`, a
/// linha de tabela em `|…|`.
fn lines(blocks: &[Block]) -> Vec<String> {
    let mut out = Vec::new();
    for block in blocks {
        match block {
            Block::Paragraph(paragraph) => {
                let heading = match paragraph.role {
                    Role::Heading(level) => format!("{} ", "#".repeat(usize::from(level))),
                    Role::Body | Role::ListItem(_) => String::new(),
                };
                out.push(format!("{heading}{}{}", marker(paragraph), plain(paragraph)));
            }
            Block::TextBox(blocks) => out.push(format!("[{}]", lines(blocks).join(" / "))),
            Block::Table(table) => out.extend(table.rows.iter().map(|row| {
                let cells = row.cells.iter().map(|cell| lines(&cell.blocks).join(" / "));
                format!("|{}|", cells.collect::<Vec<_>>().join("|"))
            })),
        }
    }
    out
}

/// O que ficou de fora, por tipo.
fn omitted(preview: &Preview) -> Vec<(Omission, u32)> {
    preview
        .notes
        .omitted
        .iter()
        .map(|(kind, count)| (*kind, *count))
        .collect()
}
