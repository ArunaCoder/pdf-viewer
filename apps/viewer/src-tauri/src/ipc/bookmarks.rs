//! Os comandos dos marcadores de leitura.

use tauri::{AppHandle, Runtime};

use super::dto::DocumentBookmarks;
use super::{blocking, state_of};
use crate::bookmarks::BookmarkList;
use crate::documents::DocumentId;
use crate::error::IpcError;
use crate::recent::RecentId;

/// Os marcadores do documento.
#[tauri::command]
pub async fn list_bookmarks<R: Runtime>(
    document_id: DocumentId,
    app: AppHandle<R>,
) -> Result<DocumentBookmarks, IpcError> {
    blocking(move || state_of(&app).document_bookmarks(document_id)).await
}

/// Troca os marcadores do documento; `false` se eles só duram o que a aba durar.
#[tauri::command]
pub async fn set_bookmarks<R: Runtime>(
    document_id: DocumentId,
    bookmarks: BookmarkList,
    app: AppHandle<R>,
) -> Result<bool, IpcError> {
    blocking(move || state_of(&app).set_bookmarks(document_id, bookmarks)).await
}

/// Quantos marcadores se perdem ao tirar da lista o recente `recent_id` ou, sem ele, ao apagar o
/// histórico inteiro.
#[tauri::command]
pub async fn count_bookmarks<R: Runtime>(recent_id: Option<RecentId>, app: AppHandle<R>) -> Result<usize, IpcError> {
    blocking(move || state_of(&app).count_bookmarks(recent_id)).await
}
