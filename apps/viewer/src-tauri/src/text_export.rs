//! O texto de um documento, num arquivo à parte.
//!
//! Quem lê o texto é o pdf.js, no webview. Aqui se confere que o que chegou é texto, e ele se
//! grava com as garantias de todo arquivo que nasce de outro (vide [`write_from`]).

use std::path::Path;
use std::slice;

use pdf_attachments::file_name::{SafeFileName, safe_file_name};

use crate::assembly::write_from;
use crate::documents::{Documents, MAX_DOCUMENT_BYTES, Source};
use crate::error::IpcError;
use crate::saving::check_size;

/// O nome sugerido para o texto do documento `name`.
pub fn suggested_name(name: &str) -> SafeFileName {
    let stem = Path::new(name).file_stem().unwrap_or_default().to_string_lossy();
    safe_file_name(&format!("{stem}.txt"))
}

/// Confere que `bytes` é texto, de um tamanho que se possa gravar.
///
/// # Errors
///
/// [`crate::error::IpcErrorCode::DocumentTooLarge`], ou o erro interno do que não é UTF-8.
pub fn check_text(bytes: &[u8]) -> Result<(), IpcError> {
    check_size(bytes, MAX_DOCUMENT_BYTES)?;
    std::str::from_utf8(bytes)
        .map(|_| ())
        .map_err(|error| IpcError::internal(format!("the exported text is not UTF-8: {error}")))
}

/// Grava o texto do documento de origem `source` em `path`, o lugar que a pessoa escolheu.
///
/// # Errors
///
/// As de [`check_text`] e as de [`write_from`].
pub fn write(documents: &Documents, source: &Source, path: &Path, bytes: &[u8]) -> Result<(), IpcError> {
    check_text(bytes)?;
    write_from(slice::from_ref(source), documents, path, bytes)
}

#[cfg(test)]
mod tests {
    use std::error::Error;
    use std::fs;

    use super::{suggested_name, write};
    use crate::documents::Documents;
    use crate::error::IpcErrorCode;
    use crate::fs_ops::mark_from_internet;

    type TestResult = Result<(), Box<dyn Error>>;

    #[test]
    fn the_name_is_the_one_of_the_document() {
        for (document, expected) in [
            ("contrato.pdf", "contrato.txt"),
            ("Ofício 12.2026.PDF", "Ofício 12.2026.txt"),
            ("sem extensão", "sem extensão.txt"),
            ("CON.pdf", "_CON.txt"),
        ] {
            assert_eq!(suggested_name(document).as_str(), expected);
        }
    }

    #[test]
    fn the_text_never_replaces_the_document() -> TestResult {
        let dir = tempfile::tempdir()?;
        let documents = Documents::default();
        let path = dir.path().join("contrato.pdf");
        fs::write(&path, b"%PDF-1.7 original")?;
        let document = documents.open_file(documents.reserve(), &path)?;
        let refused = write(&documents, &document.source, &path, "olá".as_bytes());
        assert_eq!(
            refused.err().map(|error| error.code),
            Some(IpcErrorCode::OverwritesSource)
        );
        assert_eq!(fs::read(&path)?, b"%PDF-1.7 original");

        let target = dir.path().join("contrato.txt");
        write(&documents, &document.source, &target, "olá".as_bytes())?;
        assert_eq!(fs::read_to_string(&target)?, "olá");
        Ok(())
    }

    #[test]
    fn only_text_is_written() -> TestResult {
        let dir = tempfile::tempdir()?;
        let documents = Documents::default();
        let path = dir.path().join("a.pdf");
        fs::write(&path, b"%PDF-1.7")?;
        let document = documents.open_file(documents.reserve(), &path)?;
        let target = dir.path().join("a.txt");
        assert!(write(&documents, &document.source, &target, b"MZ\x90\x00\xff").is_err());
        assert!(!target.exists());
        Ok(())
    }

    #[test]
    fn the_text_of_a_downloaded_document_stays_marked() -> TestResult {
        let dir = tempfile::tempdir()?;
        let documents = Documents::default();
        let path = dir.path().join("baixado.pdf");
        fs::write(&path, b"%PDF-1.7")?;
        mark_from_internet(&path);
        let document = documents.open_file(documents.reserve(), &path)?;
        let target = dir.path().join("baixado.txt");
        write(&documents, &document.source, &target, b"texto")?;
        let mark = fs::read(dir.path().join("baixado.txt:Zone.Identifier"))?;
        assert!(mark.starts_with(b"[ZoneTransfer]"));
        Ok(())
    }
}
