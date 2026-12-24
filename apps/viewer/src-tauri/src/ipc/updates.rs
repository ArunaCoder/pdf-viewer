//! Os comandos da atualização do app (vide [`crate::updates`]).

use tauri::{AppHandle, Runtime};

use super::dto::{CloseOutcome, TabsAfterUpdate, UpdateDto};
use super::{blocking, saving, state_of};
use crate::error::IpcError;
use crate::updates;

/// Procura uma versão mais nova; `automatic` é a procura que ninguém pediu.
#[tauri::command]
pub async fn check_update<R: Runtime>(automatic: bool, app: AppHandle<R>) -> Result<Option<UpdateDto>, IpcError> {
    blocking(move || updates::check(&app, automatic)).await
}

/// Quais abas voltam depois da atualização, para a pergunta que vem antes dela.
#[tauri::command]
pub async fn tabs_after_update<R: Runtime>(app: AppHandle<R>) -> Result<TabsAfterUpdate, IpcError> {
    blocking(move || state_of(&app).tabs_after_update()).await
}

/// Baixa e confere a versão encontrada.
#[tauri::command]
pub async fn download_update<R: Runtime>(app: AppHandle<R>) -> Result<(), IpcError> {
    blocking(move || updates::download(&app)).await
}

/// Fecha o app para instalar a versão baixada, nas mesmas condições de `close_window`.
#[tauri::command]
pub async fn install_update<R: Runtime>(interrupt: bool, app: AppHandle<R>) -> Result<CloseOutcome, IpcError> {
    blocking(move || {
        if let Some(outcome) = saving::held_by_writes(&state_of(&app).closing, interrupt) {
            return Ok(outcome);
        }
        updates::install(&app).map(|()| CloseOutcome::Closed)
    })
    .await
}
