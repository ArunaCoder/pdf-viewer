//! Os comandos de salvar as alterações e de fechar a janela com elas pendentes.
//!
//! O documento alterado chega como **corpo binário** da chamada, e o id dele num cabeçalho:
//! por JSON, os bytes triplicariam de tamanho. O caminho nunca vem do webview — é o que o
//! Rust guarda para aquele id ou o que a pessoa escolhe no seletor nativo.

use tauri::http::{HeaderMap, HeaderName};
use tauri::ipc::{CommandArg, CommandItem, InvokeBody, InvokeError};
use tauri::{AppHandle, Runtime};

use super::documents::pick_copy_path;
use super::dto::{CloseOutcome, SavedFile};
use super::{blocking, state_of};
use crate::closing::{Closing, Writes};
use crate::documents::{DocumentId, display_name};
use crate::error::IpcError;
use crate::saving;

/// O cabeçalho com o id do documento cujos bytes vêm no corpo.
const DOCUMENT_HEADER: HeaderName = HeaderName::from_static("document-id");

/// O que uma chamada traz de um documento — ele alterado, o texto dele —, no corpo.
#[derive(Debug, PartialEq, Eq)]
pub struct DocumentBody {
    pub id: DocumentId,
    pub bytes: Vec<u8>,
}

impl DocumentBody {
    fn from_parts(headers: &HeaderMap, body: &InvokeBody) -> Result<Self, IpcError> {
        let id = headers
            .get(DOCUMENT_HEADER)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.parse().ok())
            .ok_or_else(|| IpcError::internal("the call does not say which document it carries"))?;
        let bytes = binary_body(body).ok_or_else(|| IpcError::internal("the call does not carry a binary body"))?;
        Ok(Self { id, bytes })
    }
}

impl<'de, R: Runtime> CommandArg<'de, R> for DocumentBody {
    fn from_command(command: CommandItem<'de, R>) -> Result<Self, InvokeError> {
        Self::from_parts(command.message.headers(), command.message.payload()).map_err(InvokeError::from)
    }
}

/// Os bytes do corpo. Quando o protocolo próprio do Tauri não está disponível, ele manda o
/// corpo binário pela ponte de mensagens, como uma lista JSON de números.
pub fn binary_body(body: &InvokeBody) -> Option<Vec<u8>> {
    match body {
        InvokeBody::Raw(bytes) => Some(bytes.clone()),
        InvokeBody::Json(serde_json::Value::Array(numbers)) => numbers
            .iter()
            .map(|number| number.as_u64().and_then(|number| u8::try_from(number).ok()))
            .collect(),
        InvokeBody::Json(_) => None,
    }
}

/// Salva o documento alterado no arquivo de onde ele veio.
#[tauri::command]
pub async fn save_document<R: Runtime>(edited: DocumentBody, app: AppHandle<R>) -> Result<SavedFile, IpcError> {
    blocking(move || {
        let state = state_of(&app);
        let writing = state.closing.writing(state.documents.get(edited.id)?.name.clone());
        let path = saving::save_original(&state.documents, edited.id, edited.bytes)?;
        writing.done();
        log::info!("saved document {}", edited.id);
        Ok(SavedFile {
            place: state.saved_places.add(&path),
            path: path.display().to_string(),
            original: true,
        })
    })
    .await
}

/// Salva uma cópia do documento alterado onde a pessoa escolher.
#[tauri::command]
pub async fn save_edited_copy<R: Runtime>(
    edited: DocumentBody,
    app: AppHandle<R>,
) -> Result<Option<SavedFile>, IpcError> {
    blocking(move || {
        let state = state_of(&app);
        let document = state.documents.get(edited.id)?;
        // Antes do seletor: recusar depois de a pessoa escolher o lugar a faria escolher à toa.
        saving::check_edit(&document, &edited.bytes)?;
        let Some(path) = pick_copy_path(&app, &document) else {
            return Ok(None);
        };
        let writing = state.closing.writing(display_name(&path));
        let original = saving::save_copy(&state.documents, edited.id, &path, edited.bytes)?;
        writing.done();
        Ok(Some(SavedFile {
            place: state.saved_places.add(&path),
            path: path.display().to_string(),
            original,
        }))
    })
    .await
}

/// Registra se o documento tem alteração por salvar, o que decide se fechar a janela
/// pergunta antes.
#[tauri::command]
pub async fn set_unsaved<R: Runtime>(
    document_id: DocumentId,
    unsaved: bool,
    app: AppHandle<R>,
) -> Result<(), IpcError> {
    blocking(move || {
        let state = state_of(&app);
        // Um aviso que chega depois de o documento fechar não segura a janela.
        state.documents.get(document_id)?;
        state.closing.set_unsaved(document_id, unsaved);
        Ok(())
    })
    .await
}

/// O webview recebeu a pergunta sobre o que está por salvar.
#[tauri::command]
pub async fn acknowledge_close<R: Runtime>(app: AppHandle<R>) -> Result<(), IpcError> {
    blocking(move || {
        state_of(&app).closing.acknowledge();
        Ok(())
    })
    .await
}

/// Fecha a janela, com tudo já salvo ou descartado por escolha da pessoa — se nada estiver
/// sendo gravado, ou se ela quis interromper o que está.
///
/// Havendo gravação, espera um instante por ela e devolve como ficou, sem fechar: enquanto se
/// esperava, a pessoa pode ter alterado mais alguma coisa, e isso é o webview que sabe.
#[tauri::command]
pub async fn close_window<R: Runtime>(interrupt: bool, app: AppHandle<R>) -> Result<CloseOutcome, IpcError> {
    blocking(move || {
        if let Some(outcome) = held_by_writes(&state_of(&app).closing, interrupt) {
            return Ok(outcome);
        }
        if let Some(window) = crate::window::main(&app) {
            window
                .destroy()
                .map_err(|error| IpcError::internal(format!("closing the window: {error}")))?;
        }
        Ok(CloseOutcome::Closed)
    })
    .await
}

/// Por que o app não pode fechar agora, se o que está sendo gravado o segura.
pub(super) fn held_by_writes(closing: &Closing, interrupt: bool) -> Option<CloseOutcome> {
    if interrupt {
        return None;
    }
    match closing.settle_writes() {
        Writes::None => None,
        Writes::Finished => Some(CloseOutcome::Retry),
        Writes::Failed => Some(CloseOutcome::Failed),
        Writes::Running(names) => Some(CloseOutcome::Writing { names }),
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use tauri::http::{HeaderMap, HeaderValue};
    use tauri::ipc::InvokeBody;

    use super::DocumentBody;

    fn read(id: Option<&'static str>, body: &InvokeBody) -> Option<DocumentBody> {
        let headers: HeaderMap = id
            .map(|id| (super::DOCUMENT_HEADER, HeaderValue::from_static(id)))
            .into_iter()
            .collect();
        DocumentBody::from_parts(&headers, body).ok()
    }

    #[test]
    fn the_document_is_read_in_both_forms_the_bridge_sends() {
        let expected = || {
            Some(DocumentBody {
                id: 7,
                bytes: vec![37, 80],
            })
        };
        assert_eq!(read(Some("7"), &InvokeBody::Raw(vec![37, 80])), expected());
        assert_eq!(read(Some("7"), &InvokeBody::Json(json!([37, 80]))), expected());
    }

    #[test]
    fn a_call_without_the_document_or_its_bytes_is_refused() {
        for id in [None, Some(""), Some("-1"), Some("um")] {
            assert_eq!(read(id, &InvokeBody::Raw(vec![37])), None, "{id:?}");
        }
        for body in [json!([256]), json!([-1]), json!(["a"]), json!({ "documentId": 7 })] {
            assert_eq!(read(Some("7"), &InvokeBody::Json(body.clone())), None, "{body}");
        }
    }
}
