//! Os comandos da busca nos anexos: o conteúdo de um anexo, para o webview procurar nele.
//!
//! Quem procura é o webview, com o buscador do pdf.js, que é o da busca no documento: a mesma
//! palavra tem de dar o mesmo resultado nos dois. Daqui sai o conteúdo, um anexo por pedido e
//! com a soma contada ([`crate::search_budget`]); o que não coube é falha com código próprio,
//! e nunca um conteúdo cortado que parecesse inteiro.

use office_preview::{Limits, Preview, PreviewError};
use pdf_attachments::kind::FileKind;
use tauri::ipc::Response;
use tauri::{AppHandle, Runtime};

use super::attachments::{extract, find, read_index};
use super::dto::DocumentPreviewDto;
use super::{blocking, state_of};
use crate::documents::{DocumentId, OpenDocument, byte_count};
use crate::error::{IpcError, IpcErrorCode};

/// O maior PDF anexado em que se busca: um processo digitalizado, com o texto reconhecido por
/// cima das imagens, cabe.
const MAX_PDF_BYTES: u64 = 128 * 1024 * 1024;

/// O maior anexo de texto em que se busca. O webview guarda o texto inteiro, e aqui cada byte
/// pode virar um caractere; no PDF e no documento, quase tudo é imagem e fonte.
const MAX_TEXT_BYTES: u64 = 16 * 1024 * 1024;

/// O maior documento anexado que se lê, como na prévia.
const MAX_DOCUMENT_BYTES: u64 = 64 * 1024 * 1024;

/// Os bytes de um anexo PDF ou de texto, inteiros, para a busca de número `search`.
#[tauri::command]
pub async fn searchable_bytes<R: Runtime>(
    document_id: DocumentId,
    attachment_id: u32,
    search: u32,
    app: AppHandle<R>,
) -> Result<Response, IpcError> {
    blocking(move || {
        let document = state_of(&app).documents.get(document_id)?;
        Ok(Response::new(bytes_of(&document, attachment_id, search)?))
    })
    .await
}

/// O texto de um anexo `.docx` ou `.odt`, nos blocos da prévia e sem as imagens, para a busca
/// de número `search`.
#[tauri::command]
pub async fn searchable_document<R: Runtime>(
    document_id: DocumentId,
    attachment_id: u32,
    search: u32,
    app: AppHandle<R>,
) -> Result<DocumentPreviewDto, IpcError> {
    blocking(move || {
        let document = state_of(&app).documents.get(document_id)?;
        Ok(text_of(&document, attachment_id, search)?.into())
    })
    .await
}

fn bytes_of(document: &OpenDocument, attachment_id: u32, search: u32) -> Result<Vec<u8>, IpcError> {
    let index = read_index(document)?;
    let cap = match find(&index, attachment_id)?.kind() {
        FileKind::Pdf => MAX_PDF_BYTES,
        FileKind::Text => MAX_TEXT_BYTES,
        FileKind::Document | FileKind::Image(_) | FileKind::Other => {
            return Err(IpcError::new(
                IpcErrorCode::UnsupportedDocument,
                format!("attachment {attachment_id} is neither a PDF nor a text"),
            ));
        }
    };
    extract_within(document, attachment_id, search, cap)
}

fn text_of(document: &OpenDocument, attachment_id: u32, search: u32) -> Result<Preview, IpcError> {
    let bytes = extract_within(document, attachment_id, search, MAX_DOCUMENT_BYTES)?;
    let limits = Limits {
        max_images: 0,
        ..Limits::default()
    };
    within_budget(document, search, limits.max_total_bytes, |max_total_bytes| {
        let limits = Limits {
            max_total_bytes,
            ..limits
        };
        let (preview, inflated) = office_preview::read_measured(&bytes, &limits);
        (preview.map_err(PreviewError::into), inflated)
    })
}

/// Os bytes do anexo, com o teto `cap` e o que a busca ainda pode gastar.
fn extract_within(document: &OpenDocument, attachment_id: u32, search: u32, cap: u64) -> Result<Vec<u8>, IpcError> {
    within_budget(document, search, cap, |max_bytes| {
        let extracted = extract(document, attachment_id, max_bytes);
        let used = match &extracted {
            Ok((_, extracted)) => byte_count(&extracted.bytes),
            // Para saber que ele não cabe, extraiu-se até o teto.
            Err(error) if error.code == IpcErrorCode::AttachmentTooLarge => max_bytes,
            Err(_) => 0,
        };
        (extracted.map(|(_, extracted)| extracted.bytes), used)
    })
}

/// Faz `work` com o que a busca ainda pode gastar, até `cap`, e devolve à conta o que ele não
/// gastou.
///
/// O anexo que não coube por causa dos que vieram antes não é grande demais: numa busca nova
/// ele cabe, e a falha diz qual dos dois foi.
fn within_budget<T>(
    document: &OpenDocument,
    search: u32,
    cap: u64,
    work: impl FnOnce(u64) -> (Result<T, IpcError>, u64),
) -> Result<T, IpcError> {
    let granted = document.search_budget.reserve(search, cap);
    if granted == 0 {
        return Err(exhausted());
    }
    let (result, used) = work(granted);
    document.search_budget.give_back(search, granted.saturating_sub(used));
    match result {
        Err(error) if granted < cap && error.code == IpcErrorCode::AttachmentTooLarge => Err(exhausted()),
        result => result,
    }
}

fn exhausted() -> IpcError {
    IpcError::new(
        IpcErrorCode::SearchBudgetSpent,
        "this search has extracted all it is allowed to",
    )
}

#[cfg(test)]
mod tests {
    use std::error::Error;
    use std::sync::Arc;

    use lopdf::Stream;
    use pdf_attachments::AttachmentId;

    use super::{bytes_of, text_of};
    use crate::documents::{Documents, OpenDocument};
    use crate::error::{IpcError, IpcErrorCode};
    use crate::ipc::attachments::test_pdf::pdf_with_streams;
    use crate::search_budget::MAX_SEARCH_BYTES;

    type TestResult = Result<(), Box<dyn Error>>;

    fn open(files: Vec<(&str, Stream)>) -> Result<Arc<OpenDocument>, Box<dyn Error>> {
        let pdf = pdf_with_streams(files)?;
        let document = Documents::default().open_attachment("a.pdf".to_owned(), 0, AttachmentId::new(0), pdf)?;
        document.attachments(None)?;
        Ok(document)
    }

    fn plain(content: &[u8]) -> Stream {
        Stream::new(lopdf::dictionary! {}, content.to_vec())
    }

    /// Um anexo que ocupa poucos KB no PDF e rende `size` bytes.
    fn swollen(size: usize) -> Result<Stream, lopdf::Error> {
        let mut stream = plain(&vec![b' '; size]);
        stream.compress()?;
        Ok(stream)
    }

    fn code<T>(result: Result<T, IpcError>) -> Option<IpcErrorCode> {
        result.err().map(|error| error.code)
    }

    #[test]
    fn a_text_longer_than_the_preview_comes_whole() -> TestResult {
        let long = b"linha comum\n".repeat(200_000);
        let document = open(vec![("a.txt", plain(&long))])?;
        assert_eq!(bytes_of(&document, 0, 1)?.len(), long.len());
        Ok(())
    }

    #[test]
    fn what_is_not_read_says_why() -> TestResult {
        let document = open(vec![
            ("a.txt", swollen(17 * 1024 * 1024)?),
            ("b.png", plain(b"x")),
            ("c.docx", plain(b"nao e um documento")),
        ])?;
        assert_eq!(code(bytes_of(&document, 0, 1)), Some(IpcErrorCode::AttachmentTooLarge));
        assert_eq!(code(bytes_of(&document, 1, 1)), Some(IpcErrorCode::UnsupportedDocument));
        assert_eq!(code(text_of(&document, 2, 1)), Some(IpcErrorCode::UnsupportedDocument));
        assert_eq!(code(bytes_of(&document, 9, 1)), Some(IpcErrorCode::UnknownAttachment));
        Ok(())
    }

    #[test]
    fn many_small_bombs_stop_at_the_total_of_the_search() -> TestResult {
        const EACH: usize = 15 * 1024 * 1024;
        let document = open(vec![("a.txt", swollen(EACH)?)])?;
        let fits = usize::try_from(MAX_SEARCH_BYTES)? / EACH;
        for _ in 0..fits {
            assert_eq!(bytes_of(&document, 0, 1)?.len(), EACH);
        }
        assert_eq!(
            code(bytes_of(&document, 0, 1)),
            Some(IpcErrorCode::SearchBudgetSpent),
            "o anexo cabe no teto dele, e não no que resta à busca"
        );
        assert_eq!(
            bytes_of(&document, 0, 2)?.len(),
            EACH,
            "a busca seguinte começa do zero"
        );
        Ok(())
    }
}
