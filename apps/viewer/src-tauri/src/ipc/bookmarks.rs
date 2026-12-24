//! Os comandos dos marcadores de leitura.

use std::path::PathBuf;

use tauri::{AppHandle, Runtime};

use super::{blocking, state_of};
use crate::bookmarks::BookmarkList;
use crate::documents::{DocumentId, Source};
use crate::error::{IpcError, IpcErrorCode};
use crate::recent::RecentId;
use crate::state::AppState;

/// Os marcadores do documento.
#[tauri::command]
pub async fn list_bookmarks<R: Runtime>(document_id: DocumentId, app: AppHandle<R>) -> Result<BookmarkList, IpcError> {
    blocking(move || {
        let state = state_of(&app);
        let path = path_of(&state, document_id)?;
        Ok(state.bookmarks()?.of(&path))
    })
    .await
}

/// Troca os marcadores do documento.
#[tauri::command]
pub async fn set_bookmarks<R: Runtime>(
    document_id: DocumentId,
    bookmarks: BookmarkList,
    app: AppHandle<R>,
) -> Result<(), IpcError> {
    blocking(move || {
        let state = state_of(&app);
        let path = path_of(&state, document_id)?;
        state
            .bookmarks()?
            .set(&path, bookmarks)
            .map_err(|error| IpcError::io("saving the bookmarks", &error))
    })
    .await
}

/// Quantos marcadores se perdem ao tirar da lista o recente `recent_id` ou, sem ele, ao limpar
/// a lista inteira.
#[tauri::command]
pub async fn count_bookmarks<R: Runtime>(recent_id: Option<RecentId>, app: AppHandle<R>) -> Result<usize, IpcError> {
    blocking(move || {
        let state = state_of(&app);
        let Some(id) = recent_id else {
            return Ok(state.bookmarks()?.count(None));
        };
        let path = state.recent()?.get(id).map(|entry| entry.path.clone());
        Ok(match path {
            Some(path) => state.bookmarks()?.count(Some(&path)),
            None => 0,
        })
    })
    .await
}

/// Onde o documento está. O que veio de um anexo não tem lugar próprio, e os marcadores dele
/// duram o que a aba durar.
fn path_of(state: &AppState, id: DocumentId) -> Result<PathBuf, IpcError> {
    match &state.documents.get(id)?.source {
        Source::File(path) => Ok(path.clone()),
        Source::Attachment { .. } => Err(IpcError::new(
            IpcErrorCode::NotOnDisk,
            "the document came from an attachment",
        )),
    }
}
