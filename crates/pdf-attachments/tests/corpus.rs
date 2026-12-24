//! O índice contra arquivos que não saíram do `lopdf`.
//!
//! Os outros testes montam o PDF com a mesma biblioteca que o lê, e um engano dela ficaria
//! dos dois lados. Os de `tests/corpus/` foram gravados pelo `qpdf` (os cifrados e o
//! linearizado) ou escritos byte a byte (os de estrutura errada), e o conteúdo de todos é
//! texto de teste.

use std::error::Error;
use std::fs;
use std::path::PathBuf;

use pdf_attachments::{AttachmentId, AttachmentIndex, ExtractLimits, Integrity, OpenError};

type TestResult = Result<(), Box<dyn Error>>;

fn corpus(file: &str) -> Result<Vec<u8>, Box<dyn Error>> {
    let path: PathBuf = [env!("CARGO_MANIFEST_DIR"), "tests", "corpus", file].iter().collect();
    Ok(fs::read(path)?)
}

/// O nome, o tamanho extraído (ou nada, se não se extrai) e o veredito de cada anexo.
fn listing<'a>(index: &'a AttachmentIndex, source: &[u8]) -> Vec<(&'a str, Option<(usize, Integrity)>)> {
    index
        .attachments()
        .map(|attachment| {
            let extracted = index.extract(source, attachment.id, ExtractLimits::default()).ok();
            (
                attachment.name.as_str(),
                extracted.map(|extracted| (extracted.bytes.len(), extracted.integrity)),
            )
        })
        .collect()
}

const fn whole(size: usize) -> (usize, Integrity) {
    (size, Integrity::NotDeclared)
}

#[test]
fn encrypted_files_open_with_the_password() -> TestResult {
    for (file, password) in [
        ("aes128-user-password.pdf", Some("abre")),
        ("aes128-user-password.pdf", Some("dono")),
        ("aes256-object-streams.pdf", Some("abre")),
        ("aes256-linearized.pdf", None),
    ] {
        let bytes = corpus(file)?;
        let index = AttachmentIndex::open(&bytes, password)?;
        assert_eq!(
            listing(&index, &bytes),
            [("segredo ação.txt", Some(whole(558))), ("dois.xml", Some(whole(548)))],
            "{file}"
        );
        assert!(!index.is_incomplete(), "{file}");
    }
    Ok(())
}

/// Pedir a senha seria um beco: com ela, o nome e o conteúdo sairiam embaralhados.
#[test]
fn encryption_of_only_the_attachments_is_named_as_unsupported() -> TestResult {
    for (file, password) in [
        ("only-attachments-encrypted.pdf", None),
        ("only-attachments-encrypted-password.pdf", None),
        ("only-attachments-encrypted-password.pdf", Some("abre")),
    ] {
        let result = AttachmentIndex::open(&corpus(file)?, password);
        assert!(
            matches!(result, Err(OpenError::UnsupportedEncryption)),
            "{file}: {result:?}"
        );
    }
    Ok(())
}

/// O leitor de páginas abre todos estes, e o painel não pode dizer que não há anexos.
#[test]
fn a_wrong_reference_table_does_not_hide_the_attachments() -> TestResult {
    for (file, expected) in [
        ("xref-shifted.pdf", &["nota.xml", "dois.txt"][..]),
        ("xref-wrong-catalog.pdf", &["nota.xml", "dois.txt"]),
        ("xref-wrong-attachment.pdf", &["nota.xml"]),
        ("xref-all-free.pdf", &["nota.xml"]),
        ("wrong-root.pdf", &["nota.xml"]),
    ] {
        let bytes = corpus(file)?;
        let index = AttachmentIndex::open(&bytes, None)?;
        let names: Vec<_> = index.attachments().map(|attachment| attachment.name.as_str()).collect();
        assert_eq!(names, expected, "{file}");
        assert!(
            listing(&index, &bytes)
                .iter()
                .all(|(_, extracted)| *extracted == Some(whole(38))),
            "{file}"
        );
        assert!(!index.is_incomplete(), "{file}: a segunda leitura achou tudo");
    }
    Ok(())
}

#[test]
fn updates_and_compressed_reference_tables_are_read() -> TestResult {
    let bytes = corpus("incremental-update.pdf")?;
    let index = AttachmentIndex::open(&bytes, None)?;
    assert_eq!(
        listing(&index, &bytes),
        [("v2.txt", Some(whole(4))), ("v1.txt", Some(whole(36)))]
    );
    let bytes = corpus("xref-stream.pdf")?;
    let index = AttachmentIndex::open(&bytes, None)?;
    assert_eq!(
        listing(&index, &bytes),
        [("nota.xml", Some(whole(38))), ("dois.txt", Some(whole(38)))]
    );
    Ok(())
}

#[test]
fn a_portfolio_from_another_writer_is_recognised() -> TestResult {
    let bytes = corpus("portfolio-folder.pdf")?;
    let index = AttachmentIndex::open(&bytes, None)?;
    assert_eq!(
        listing(&index, &bytes),
        [("mensagem.eml", Some(whole(1000))), ("anexo.pdf", Some(whole(10)))]
    );
    let presentation = index.presentation();
    assert!(presentation.is_portfolio && presentation.opens_panel);
    assert_eq!(presentation.initial.map(AttachmentId::get), Some(0));
    Ok(())
}

#[test]
fn every_filter_yields_the_same_content() -> TestResult {
    let bytes = corpus("filters.pdf")?;
    let index = AttachmentIndex::open(&bytes, None)?;
    for (name, extracted) in listing(&index, &bytes) {
        // Imagem: o filtro descreve os pixels, e não um arquivo.
        let expected = (name != "dct.txt").then_some((1000, Integrity::SizeMatches));
        assert_eq!(extracted, expected, "{name}");
    }
    Ok(())
}

/// O conteúdo que não saiu inteiro nunca passa por bom, e o que só foi descrito de um jeito
/// incomum — por referência, com o tamanho errado — sai inteiro.
#[test]
fn damaged_content_is_told_apart_from_unusual_content() -> TestResult {
    let bytes = corpus("filters-indirect-and-damaged.pdf")?;
    let index = AttachmentIndex::open(&bytes, None)?;
    assert_eq!(
        listing(&index, &bytes),
        [
            ("filter-indireto.txt", Some(whole(1000))),
            ("parms-indireto.txt", Some(whole(1000))),
            ("flate-truncado.bin", Some((1435, Integrity::Damaged))),
            ("flate-lixo.bin", None),
            ("flate-truncado-com-size.bin", Some((1435, Integrity::Damaged))),
            ("flate-1-byte-trocado.bin", Some((4000, Integrity::Damaged))),
            ("length-indireto.txt", Some(whole(1000))),
            ("length-errado.txt", Some(whole(1000))),
            ("length-errado-semfiltro.txt", Some(whole(1000))),
            ("length-zero.txt", Some(whole(1000))),
            ("sem-length.txt", Some((1000, Integrity::Damaged))),
        ],
        "sem o tamanho nem um filtro que marque o fim, não há como saber se está inteiro"
    );
    Ok(())
}
