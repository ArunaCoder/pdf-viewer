//! O comando de exportar o texto de um documento (vide `crate::text_export`).

use tauri::{AppHandle, Runtime};

use super::dto::SavedText;
use super::saving::DocumentBody;
use super::{blocking, file_dialog, state_of};
use crate::documents::display_name;
use crate::error::IpcError;
use crate::text_export;

/// Grava o texto do documento onde a pessoa escolher, e devolve onde; `None` se ela desistir.
#[tauri::command]
pub async fn export_text<R: Runtime>(text: DocumentBody, app: AppHandle<R>) -> Result<Option<SavedText>, IpcError> {
    blocking(move || {
        let state = state_of(&app);
        let document = state.documents.get(text.id)?;
        // Antes do seletor: recusar depois de a pessoa escolher o lugar a faria escolher à toa.
        text_export::check_text(&text.bytes)?;
        let picked = file_dialog(&app, "Exportar o texto do PDF")
            .set_file_name(text_export::suggested_name(&document.name).as_str())
            .add_filter("Documento de texto", &["txt"])
            .blocking_save_file();
        let Some(path) = picked.and_then(|path| path.into_path().ok()) else {
            return Ok(None);
        };
        let writing = state.closing.writing(display_name(&path));
        text_export::write(&state.documents, &document.source, &path, &text.bytes)?;
        writing.done();
        log::info!("exported the text of document {}", text.id);
        Ok(Some(SavedText {
            place: state.saved_places.add(&path),
            path: path.display().to_string(),
        }))
    })
    .await
}
