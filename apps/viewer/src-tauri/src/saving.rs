//! Gravar o que a pessoa fez sobre um documento — o formulário preenchido, a anotação.
//!
//! O pdf.js gera o arquivo novo como **atualização incremental**: os bytes do original, sem
//! tocar em nenhum, mais o que mudou no fim (PDF 32000-1 §7.5.6). É dessa forma que saem as
//! três garantias daqui, que não dependem de o webview se comportar bem:
//!
//! - o conteúdo só é aceito se **começa pelo documento que foi aberto** ([`check_edit`]). Um
//!   webview tomado por um PDF hostil consegue acrescentar ao arquivo, nunca apagar o que
//!   havia nele — e a assinatura digital que o original tinha continua verificável;
//! - o arquivo do usuário só é trocado se ainda tem **o conteúdo que o app conhece**; o que
//!   outro programa gravou no meio-tempo não se perde;
//! - a troca é **de uma vez**: o arquivo novo é escrito inteiro ao lado e só então toma o
//!   lugar do antigo. Qualquer falha antes disso deixa o original como estava.

use std::fs::{self, File};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::documents::{DocumentId, Documents, MAX_DOCUMENT_BYTES, OpenDocument, Source};
use crate::error::{IpcError, IpcErrorCode};
use crate::file_version::FileVersion;
use crate::fs_ops::{carry_internet_mark, has_content, replace_with, write_downloaded};

const WHAT: &str = "saving the document";

/// Confere que `bytes` é o documento aberto mais um acréscimo, dentro do tamanho que o app
/// sabe abrir de novo.
///
/// # Errors
///
/// [`IpcErrorCode::DocumentTooLarge`] ou [`IpcErrorCode::EditMismatch`].
pub fn check_edit(document: &OpenDocument, bytes: &[u8]) -> Result<(), IpcError> {
    check_size(bytes, MAX_DOCUMENT_BYTES)?;
    if bytes.starts_with(document.opened_bytes()) {
        Ok(())
    } else {
        Err(IpcError::new(
            IpcErrorCode::EditMismatch,
            format!("the new content does not extend document {}", document.id),
        ))
    }
}

/// Confere que `bytes` não passa de `limit`.
///
/// # Errors
///
/// [`IpcErrorCode::DocumentTooLarge`].
pub fn check_size(bytes: &[u8], limit: u64) -> Result<(), IpcError> {
    if u64::try_from(bytes.len()).is_ok_and(|size| size <= limit) {
        return Ok(());
    }
    Err(IpcError::new(
        IpcErrorCode::DocumentTooLarge,
        format!("the new content exceeds {limit} bytes"),
    ))
}

/// Grava `bytes` no arquivo de onde o documento veio, e devolve o caminho dele. A partir
/// daí o documento aberto é o que foi gravado.
///
/// # Errors
///
/// As recusas de [`check_edit`]; [`IpcErrorCode::NotOnDisk`] para o documento que veio de um
/// anexo; [`IpcErrorCode::ReadOnlyFile`]; [`IpcErrorCode::FileChanged`] se o arquivo não tem
/// mais o conteúdo que o app conhece; e a falha do disco. Em todas, o arquivo fica como
/// estava.
pub fn save_original(documents: &Documents, id: DocumentId, bytes: Vec<u8>) -> Result<PathBuf, IpcError> {
    let document = documents.get(id)?;
    let Source::File(path) = &document.source else {
        return Err(IpcError::new(
            IpcErrorCode::NotOnDisk,
            "the document came from an attachment",
        ));
    };
    check_edit(&document, &bytes)?;
    replace_original(path, &document.bytes, &bytes)?;
    adopt(documents, id, bytes, path);
    Ok(path.clone())
}

fn replace_original(path: &Path, known: &[u8], bytes: &[u8]) -> Result<(), IpcError> {
    let io_error = |error: io::Error| IpcError::io(WHAT, &error);
    let reach_error = |error: io::Error| IpcError::reading(path, &error);
    let target = through_link(path).map_err(reach_error)?;
    let metadata = fs::metadata(&target).map_err(reach_error)?;
    if metadata.permissions().readonly() {
        return Err(IpcError::new(
            IpcErrorCode::ReadOnlyFile,
            format!("{} is read-only", target.display()),
        ));
    }
    replace_with(&target, bytes, |temporary| {
        // O arquivo trocado é outro para o sistema, e a marca de baixado não o acompanha.
        carry_internet_mark(&target, temporary);
        // Conferido por último, com o novo já escrito, para sobrar o menor intervalo possível
        // entre a conferência e a troca.
        if has_content(&target, known).map_err(SwapError::Io)? {
            Ok(())
        } else {
            Err(SwapError::Changed)
        }
    })
    .map_err(|error| match error {
        SwapError::Io(error) => io_error(error),
        SwapError::Changed => IpcError::new(
            IpcErrorCode::FileChanged,
            format!("{} changed on disk after it was opened", target.display()),
        ),
    })
}

/// Por que o arquivo não foi trocado.
enum SwapError {
    Io(io::Error),
    Changed,
}

impl From<io::Error> for SwapError {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

/// O arquivo para o qual `path` aponta, se for um atalho do sistema de arquivos: a troca
/// substituiria o atalho por um arquivo comum, e o verdadeiro ficaria sem as alterações.
fn through_link(path: &Path) -> io::Result<PathBuf> {
    if fs::symlink_metadata(path)?.is_symlink() {
        fs::canonicalize(path)
    } else {
        Ok(path.to_path_buf())
    }
}

/// Grava `bytes` como cópia em `path`, o lugar que a pessoa escolheu. Escolher o próprio
/// arquivo do documento é salvar no original, com as recusas de [`save_original`]. Devolve se
/// foi isso o que aconteceu.
///
/// # Errors
///
/// As recusas de [`check_edit`], as do original e a falha do disco.
pub fn save_copy(documents: &Documents, id: DocumentId, path: &Path, bytes: Vec<u8>) -> Result<bool, IpcError> {
    let document = documents.get(id)?;
    check_edit(&document, &bytes)?;
    write_chosen(documents, &document, path, bytes.into())
}

/// Grava em `path` uma cópia do documento como ele está. O próprio arquivo do documento tem
/// as mesmas recusas de [`save_copy`]: regravar o que está aberto por cima do que outro
/// programa gravou também perde trabalho. Devolve se foi ele que se gravou.
///
/// # Errors
///
/// As recusas do original e a falha do disco.
pub fn copy_unchanged(documents: &Documents, id: DocumentId, path: &Path) -> Result<bool, IpcError> {
    let document = documents.get(id)?;
    write_chosen(documents, &document, path, Arc::clone(&document.bytes))
}

fn write_chosen(
    documents: &Documents,
    document: &OpenDocument,
    path: &Path,
    bytes: Arc<Vec<u8>>,
) -> Result<bool, IpcError> {
    if !matches!(&document.source, Source::File(original) if is_same_file(original, path)) {
        write_copy(document, path, &bytes)?;
        return Ok(false);
    }
    // O original que sumiu do disco não tem versão de ninguém a proteger: a cópia o traz de
    // volta. Na dúvida, ele está lá.
    if matches!(path.try_exists(), Ok(false)) {
        write_copy(document, path, &bytes)?;
    } else {
        replace_original(path, &document.bytes, &bytes)?;
    }
    adopt(documents, document.id, bytes, path);
    Ok(true)
}

/// Faz de `bytes`, já gravado em `path`, o conteúdo do documento aberto.
fn adopt(documents: &Documents, id: DocumentId, bytes: impl Into<Arc<Vec<u8>>>, path: &Path) {
    if let Err(error) = documents.replace_content(id, bytes, version_of(path)) {
        // Gravado e fechado no meio-tempo: não há mais documento para atualizar.
        log::info!("the document was closed while it was saved: {error}");
    }
}

/// Grava `bytes` em `path` com a marca de origem do documento: a cópia do que veio de um
/// anexo ou da internet continua sendo de lá.
///
/// # Errors
///
/// A falha de gravar a cópia.
fn write_copy(document: &OpenDocument, path: &Path, bytes: &[u8]) -> Result<(), IpcError> {
    let written = match &document.source {
        Source::File(original) => replace_with(path, bytes, |temporary| -> io::Result<()> {
            // Antes da troca: a pessoa pode ter escolhido o próprio original, que some com ela.
            carry_internet_mark(original, temporary);
            Ok(())
        }),
        Source::Attachment { .. } => write_downloaded(path, bytes).map(|_| ()),
    };
    written.map_err(|error| IpcError::io("saving the document copy", &error))
}

/// A versão do arquivo que acabou de ser gravado em `path`, lida depois da troca: o número do
/// arquivo só é o definitivo com ele no lugar. Sem ela, o documento só deixa de ser
/// reconhecido quando o arquivo for pedido de novo.
fn version_of(path: &Path) -> Option<FileVersion> {
    File::open(path).and_then(|file| FileVersion::of(&file)).ok()
}

/// Se os dois caminhos são do mesmo arquivo.
pub fn is_same_file(one: &Path, other: &Path) -> bool {
    match (fs::canonicalize(one), fs::canonicalize(other)) {
        (Ok(one), Ok(other)) => one == other,
        // O arquivo ainda não existe, ou o volume não resolve caminhos.
        _ => one == other,
    }
}

#[cfg(test)]
mod tests {
    use std::assert_matches;
    use std::error::Error;
    use std::fs;
    use std::path::{Path, PathBuf};

    use pdf_attachments::AttachmentId;

    use super::{check_edit, check_size, copy_unchanged, save_copy, save_original, version_of};
    use crate::documents::{DocumentId, Documents};
    use crate::error::{IpcError, IpcErrorCode};

    type TestResult = Result<(), Box<dyn Error>>;

    const ORIGINAL: &[u8] = b"%PDF-1.7\noriginal\n%%EOF\n";
    const EDITED: &[u8] = b"%PDF-1.7\noriginal\n%%EOF\npreenchido\n%%EOF\n";
    const EDITED_AGAIN: &[u8] = b"%PDF-1.7\noriginal\n%%EOF\nde novo\n%%EOF\n";

    struct Opened {
        dir: tempfile::TempDir,
        path: PathBuf,
        documents: Documents,
        id: DocumentId,
    }

    fn opened() -> Result<Opened, Box<dyn Error>> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("requerimento.pdf");
        fs::write(&path, ORIGINAL)?;
        let documents = Documents::default();
        let id = documents.open_file(documents.reserve(), &path)?.id;
        Ok(Opened {
            dir,
            path,
            documents,
            id,
        })
    }

    fn files_in(dir: &Path) -> Result<Vec<String>, Box<dyn Error>> {
        let mut names = fs::read_dir(dir)?
            .map(|entry| entry.map(|entry| entry.file_name().to_string_lossy().into_owned()))
            .collect::<Result<Vec<_>, _>>()?;
        names.sort();
        Ok(names)
    }

    fn code<T>(result: Result<T, IpcError>) -> Option<IpcErrorCode> {
        result.err().map(|error| error.code)
    }

    #[test]
    fn the_filled_form_replaces_the_original_and_becomes_the_open_document() -> TestResult {
        let Opened {
            dir,
            path,
            documents,
            id,
        } = opened()?;
        assert_eq!(save_original(&documents, id, EDITED.to_vec())?, path);
        assert_eq!(fs::read(&path)?, EDITED);
        assert_eq!(*documents.get(id)?.bytes, EDITED);
        assert_eq!(files_in(dir.path())?, ["requerimento.pdf"], "nenhum temporário ficou");

        // O pdf.js continua com o documento como foi aberto: a segunda gravação também parte
        // dele, e substitui a primeira.
        save_original(&documents, id, EDITED_AGAIN.to_vec())?;
        assert_eq!(fs::read(&path)?, EDITED_AGAIN);
        Ok(())
    }

    #[test]
    fn the_file_the_app_saved_is_still_the_open_document() -> TestResult {
        let Opened {
            dir: _dir,
            path,
            documents,
            id,
        } = opened()?;
        let asked_again = || {
            documents
                .open_file(documents.reserve(), &path)
                .map(|document| document.id)
        };
        let mut before = version_of(&path);
        let mut still_open = |case: &str, saved: Result<(), IpcError>| -> TestResult {
            saved?;
            let after = version_of(&path);
            assert_ne!(after, before, "{case}: o arquivo é outro para o sistema");
            assert_eq!(asked_again()?, id, "{case}: pedido de novo, leva à aba aberta");
            before = after;
            Ok(())
        };
        still_open(
            "no original",
            save_original(&documents, id, EDITED.to_vec()).map(|_| ()),
        )?;
        still_open(
            "cópia por cima do original",
            save_copy(&documents, id, &path, EDITED_AGAIN.to_vec()).map(|_| ()),
        )?;
        still_open(
            "cópia sem alteração por cima do original",
            copy_unchanged(&documents, id, &path).map(|_| ()),
        )?;

        // O que outro programa grava depois continua sendo outra versão.
        fs::write(&path, [EDITED, b"de outro programa"].concat())?;
        assert_ne!(asked_again()?, id);
        Ok(())
    }

    #[test]
    fn content_that_does_not_extend_the_opened_document_is_refused() -> TestResult {
        let Opened {
            dir: _dir,
            path,
            documents,
            id,
        } = opened()?;
        let rewritten = [b"%PDF-1.7\nORIGINAL".as_slice(), ORIGINAL].concat();
        for (case, bytes) in [
            ("vazio", Vec::new()),
            ("cortado", ORIGINAL.get(..10).unwrap_or_default().to_vec()),
            ("reescrito", rewritten),
        ] {
            let elsewhere = path.with_file_name("copia.pdf");
            assert_eq!(
                code(save_original(&documents, id, bytes.clone())),
                Some(IpcErrorCode::EditMismatch),
                "{case}, no original"
            );
            assert_eq!(
                code(save_copy(&documents, id, &elsewhere, bytes)),
                Some(IpcErrorCode::EditMismatch),
                "{case}, em cópia"
            );
            assert!(!elsewhere.exists());
        }
        assert_eq!(fs::read(&path)?, ORIGINAL);
        Ok(())
    }

    #[test]
    fn a_file_changed_by_another_program_is_not_overwritten() -> TestResult {
        let Opened {
            dir,
            path,
            documents,
            id,
        } = opened()?;
        // O mesmo tamanho: só o conteúdo diz que é outro arquivo.
        let changed = String::from_utf8(ORIGINAL.to_vec())?.replace("original", "de outro");
        fs::write(&path, &changed)?;
        assert_eq!(
            code(save_original(&documents, id, EDITED.to_vec())),
            Some(IpcErrorCode::FileChanged)
        );
        assert_eq!(fs::read(&path)?, changed.as_bytes());
        assert_eq!(*documents.get(id)?.bytes, ORIGINAL, "o documento aberto não mudou");
        assert_eq!(files_in(dir.path())?, ["requerimento.pdf"]);

        // A saída que a interface oferece continua aberta.
        let copy = path.with_file_name("copia.pdf");
        save_copy(&documents, id, &copy, EDITED.to_vec())?;
        assert_eq!(fs::read(&copy)?, EDITED);
        Ok(())
    }

    #[test]
    fn a_read_only_file_is_refused() -> TestResult {
        let Opened {
            dir: _dir,
            path,
            documents,
            id,
        } = opened()?;
        let mut permissions = fs::metadata(&path)?.permissions();
        permissions.set_readonly(true);
        fs::set_permissions(&path, permissions)?;
        assert_eq!(
            code(save_original(&documents, id, EDITED.to_vec())),
            Some(IpcErrorCode::ReadOnlyFile)
        );
        assert_eq!(fs::read(&path)?, ORIGINAL);
        Ok(())
    }

    #[test]
    fn a_file_that_is_gone_is_reported_and_not_recreated() -> TestResult {
        let Opened {
            dir: _dir,
            path,
            documents,
            id,
        } = opened()?;
        fs::remove_file(&path)?;
        assert_eq!(
            code(save_original(&documents, id, EDITED.to_vec())),
            Some(IpcErrorCode::FileNotFound)
        );
        assert!(!path.exists());
        Ok(())
    }

    #[test]
    fn a_document_from_an_attachment_has_no_original_and_saves_as_a_marked_copy() -> TestResult {
        let dir = tempfile::tempdir()?;
        let documents = Documents::default();
        let id = documents
            .open_attachment("anexo.pdf".to_owned(), 1, AttachmentId::new(0), ORIGINAL.to_vec())?
            .id;
        assert_eq!(
            code(save_original(&documents, id, EDITED.to_vec())),
            Some(IpcErrorCode::NotOnDisk)
        );
        let copy = dir.path().join("anexo.pdf");
        save_copy(&documents, id, &copy, EDITED.to_vec())?;
        assert_eq!(fs::read(&copy)?, EDITED);
        let mark = dir.path().join("anexo.pdf:Zone.Identifier");
        assert!(fs::read_to_string(mark)?.contains("ZoneId=3"));
        Ok(())
    }

    #[test]
    fn a_copy_over_the_original_is_a_save() -> TestResult {
        let Opened {
            dir,
            path,
            documents,
            id,
        } = opened()?;
        let same_file = dir.path().join("..").join(dir.path().file_name().ok_or("pasta")?);
        let same_file = same_file.join("requerimento.pdf");
        assert!(
            save_copy(&documents, id, &same_file, EDITED.to_vec())?,
            "outro texto de caminho, o mesmo arquivo"
        );
        assert_eq!(fs::read(&path)?, EDITED);
        assert_eq!(
            *documents.get(id)?.bytes,
            EDITED,
            "senão a próxima gravação acusaria o arquivo de ter mudado"
        );
        assert!(copy_unchanged(&documents, id, &same_file)?);
        let elsewhere = dir.path().join("copia.pdf");
        assert!(!save_copy(&documents, id, &elsewhere, EDITED_AGAIN.to_vec())?);
        assert!(!copy_unchanged(&documents, id, &elsewhere)?);
        Ok(())
    }

    #[test]
    fn a_failure_while_writing_leaves_the_folder_as_it_was() -> TestResult {
        let Opened {
            dir,
            path,
            documents,
            id,
        } = opened()?;
        // No lugar do arquivo, uma pasta: a conferência falha com o temporário já escrito.
        fs::remove_file(&path)?;
        fs::create_dir(&path)?;
        assert_matches!(save_original(&documents, id, EDITED.to_vec()), Err(_));
        assert_eq!(files_in(dir.path())?, ["requerimento.pdf"]);
        assert!(path.is_dir());
        Ok(())
    }

    #[test]
    fn an_unchanged_copy_over_the_original_never_undoes_another_program() -> TestResult {
        let Opened {
            dir,
            path,
            documents,
            id,
        } = opened()?;
        let changed = String::from_utf8(ORIGINAL.to_vec())?.replace("original", "de outro");
        fs::write(&path, &changed)?;
        assert_eq!(
            code(copy_unchanged(&documents, id, &path)),
            Some(IpcErrorCode::FileChanged)
        );
        assert_eq!(fs::read(&path)?, changed.as_bytes(), "a versão do outro programa fica");

        fs::write(&path, ORIGINAL)?;
        let mut permissions = fs::metadata(&path)?.permissions();
        permissions.set_readonly(true);
        fs::set_permissions(&path, permissions)?;
        assert_eq!(
            code(copy_unchanged(&documents, id, &path)),
            Some(IpcErrorCode::ReadOnlyFile)
        );
        assert_eq!(files_in(dir.path())?, ["requerimento.pdf"]);
        Ok(())
    }

    #[test]
    fn a_copy_brings_back_the_original_that_is_gone() -> TestResult {
        let Opened {
            dir: _dir,
            path,
            documents,
            id,
        } = opened()?;
        for (case, saved, expected) in [
            ("sem alteração", None, ORIGINAL),
            ("com alteração", Some(EDITED), EDITED),
        ] {
            fs::remove_file(&path)?;
            let is_original = match saved {
                Some(bytes) => save_copy(&documents, id, &path, bytes.to_vec())?,
                None => copy_unchanged(&documents, id, &path)?,
            };
            assert!(is_original, "{case}");
            assert_eq!(fs::read(&path)?, expected, "{case}");
            let again = documents.open_file(documents.reserve(), &path)?;
            assert_eq!(again.id, id, "{case}: o arquivo que voltou é o da aba aberta");
        }
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn saving_through_a_link_updates_the_real_file() -> TestResult {
        let Opened {
            dir, path, documents, ..
        } = opened()?;
        let link = dir.path().join("atalho.pdf");
        std::os::unix::fs::symlink(&path, &link)?;
        let id = documents.open_file(documents.reserve(), &link)?.id;
        save_original(&documents, id, EDITED.to_vec())?;
        assert_eq!(fs::read(&path)?, EDITED);
        assert!(fs::symlink_metadata(&link)?.is_symlink());
        Ok(())
    }

    #[test]
    fn content_the_app_could_not_open_again_is_refused() -> TestResult {
        let Opened {
            dir: _dir,
            documents,
            id,
            ..
        } = opened()?;
        check_edit(documents.get(id)?.as_ref(), EDITED)?;
        assert!(check_size(b"1234", 4).is_ok());
        assert_eq!(code(check_size(b"12345", 4)), Some(IpcErrorCode::DocumentTooLarge));
        Ok(())
    }
}
