//! Os comandos do próprio app: as preferências e o que a tela Sobre mostra.

use serde_json::{Map, Value};
use tauri::{AppHandle, Runtime};
use tauri_plugin_opener::OpenerExt as _;

use super::dto::AboutDto;
use super::{blocking, state_of};
use crate::error::{IpcError, IpcErrorCode};
use crate::{about, default_app, diagnostics, logger, window};

/// Muda as preferências de `changes`, na forma `{ grupo: { nome: valor } }`. A que não pôde ser
/// gravada vale até o app fechar, e a falha diz isso.
#[tauri::command]
pub async fn update_settings<R: Runtime>(changes: Map<String, Value>, app: AppHandle<R>) -> Result<(), IpcError> {
    blocking(move || {
        let state = state_of(&app);
        let updated = state.update_settings(&changes);
        let theme = state.settings()?.current().appearance.theme;
        if let Some(window) = window::main(&app) {
            window::apply_theme(&window, theme);
        }
        updated
    })
    .await
}

/// Abre a tela do Windows em que a pessoa escolhe o leitor padrão de PDF.
#[tauri::command]
pub async fn open_default_apps<R: Runtime>(app: AppHandle<R>) -> Result<(), IpcError> {
    blocking(move || default_app::show_system_page(&app)).await
}

/// As versões do app e do que está embaixo dele.
#[tauri::command]
pub async fn about<R: Runtime>(app: AppHandle<R>) -> Result<AboutDto, IpcError> {
    blocking(move || {
        Ok(AboutDto {
            version: app.package_info().version.to_string(),
            webview: tauri::webview_version().ok(),
            system: about::system(),
        })
    })
    .await
}

/// O fim do log, já sem caminhos nem nomes de arquivo, para acompanhar um pedido de ajuda.
#[tauri::command]
pub async fn recent_log<R: Runtime>(app: AppHandle<R>) -> Result<String, IpcError> {
    blocking(move || {
        let path = logger::file(&app).map_err(|error| IpcError::internal(error.to_string()))?;
        diagnostics::recent_log(&path).map_err(|error| IpcError::io("reading the log", &error))
    })
    .await
}

/// Mostra o log na pasta dele.
#[tauri::command]
pub async fn show_log_folder<R: Runtime>(app: AppHandle<R>) -> Result<(), IpcError> {
    blocking(move || {
        let path = logger::file(&app).map_err(|error| IpcError::internal(error.to_string()))?;
        app.opener()
            .reveal_item_in_dir(path)
            .map_err(|error| IpcError::new(IpcErrorCode::Io, format!("revealing the log: {error}")))
    })
    .await
}
