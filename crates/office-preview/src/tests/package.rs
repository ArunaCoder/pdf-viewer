//! O pacote: o formato decidido pelo conteúdo, as macros e os caminhos das partes.

use super::{MAIN_TYPE, REL, TestResult, docx, docx_typed, lines, preview, zip_of};
use crate::PreviewError;
use crate::archive::resolve_path;

#[test]
fn the_format_is_decided_by_the_content_not_the_name() -> TestResult {
    let sheet = docx_typed(
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml",
        "",
        "",
        &[],
    )?;
    assert!(
        matches!(preview(&sheet), Err(PreviewError::NotADocument)),
        "uma planilha no contêiner do Word"
    );
    assert!(matches!(
        preview(b"MZ\x90\x00 executavel"),
        Err(PreviewError::NotADocument)
    ));
    assert!(matches!(
        preview(&zip_of(&[("qualquer.txt", b"x")])?),
        Err(PreviewError::NotADocument)
    ));
    assert!(matches!(
        preview(b"\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1 cifrado"),
        Err(PreviewError::Encrypted)
    ));
    let calc = zip_of(&[("mimetype", b"application/vnd.oasis.opendocument.spreadsheet")])?;
    assert!(matches!(preview(&calc), Err(PreviewError::NotADocument)));
    Ok(())
}

#[test]
fn docx_macros_are_reported_and_never_run() -> TestResult {
    let macro_type = "application/vnd.ms-word.document.macroEnabled.main+xml";
    let body = "<w:p><w:r><w:t>texto</w:t></w:r></w:p>";
    let with_type = preview(&docx_typed(macro_type, body, "", &[])?)?;
    assert!(with_type.notes.has_macros, "o tipo da parte é de documento com macro");

    let with_project = preview(&docx(body, "", &[("word/vbaProject.bin", b"\xD0\xCF\x11\xE0")])?)?;
    assert!(with_project.notes.has_macros, "o projeto VBA dentro do pacote");
    assert_eq!(lines(&with_project.blocks), ["texto"]);

    let clean = preview(&docx(body, "", &[])?)?;
    assert!(!clean.notes.has_macros);
    Ok(())
}

#[test]
fn part_paths_resolve_inside_the_archive() {
    assert_eq!(resolve_path("word", "media/a.png"), "word/media/a.png");
    assert_eq!(resolve_path("word", "../media/a.png"), "media/a.png");
    assert_eq!(resolve_path("word", "/word/./a.png"), "word/a.png");
    assert_eq!(
        resolve_path("word", "../../../../Windows/x.dll"),
        "Windows/x.dll",
        "o `..` para na raiz do ZIP"
    );
}

#[test]
fn part_names_ignore_case_and_encoding() -> TestResult {
    let types = format!(r#"<Types><Override PartName="/Word/Document.xml" ContentType="{MAIN_TYPE}"/></Types>"#);
    let rels = format!(
        r#"<Relationships><Relationship Id="r" Type="{REL}/officeDocument" Target="/word/document.xml"/></Relationships>"#
    );
    let document = r#"<?xml version="1.0" encoding="UTF-16"?><d><body><p><r><t>cláusula</t></r></p></body></d>"#;
    let mut utf16 = vec![0xFF, 0xFE];
    utf16.extend(document.encode_utf16().flat_map(u16::to_le_bytes));
    let bytes = zip_of(&[
        ("[content_types].xml", types.as_bytes()),
        ("_rels/.rels", rels.as_bytes()),
        ("Word/Document.XML", &utf16),
    ])?;
    assert_eq!(lines(&preview(&bytes)?.blocks), ["cláusula"]);
    Ok(())
}
