//! Os comandos do próprio app: as preferências e o que a tela Sobre mostra.

use serde_json::{Map, Value};
use tauri::{AppHandle, Runtime};

use super::dto::AboutDto;
use super::{blocking, state_of};
use crate::error::IpcError;
use crate::settings::UpdateError;
use crate::{about, window};

/// Muda as preferências de `changes`, na forma `{ grupo: { nome: valor } }`. A que não pôde ser
/// gravada vale até o app fechar, e a falha diz isso.
#[tauri::command]
pub async fn update_settings<R: Runtime>(changes: Map<String, Value>, app: AppHandle<R>) -> Result<(), IpcError> {
    blocking(move || {
        let state = state_of(&app);
        let updated = state.settings()?.update(&changes);
        let theme = state.settings()?.current().appearance.theme;
        if let Some(window) = window::main(&app) {
            window::apply_theme(&window, theme);
        }
        match updated {
            Ok(_) => Ok(()),
            Err(UpdateError::NotSaved(error)) => Err(IpcError::io("saving the settings", &error)),
            Err(error @ UpdateError::Invalid(_)) => Err(IpcError::internal(error.to_string())),
        }
    })
    .await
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
