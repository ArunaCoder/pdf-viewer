//! A casca Tauri do visualizador: janela, plugins, estado e os caminhos por onde um PDF
//! chega ao app.
//!
//! Um PDF chega por quatro caminhos, e todos terminam em `state::AppState`:
//!
//! - o **seletor** (`pick_documents`), pedido pelo webview e aberto pelo Rust;
//! - a **linha de comando** — o duplo clique num `.pdf` associado ao app, o "Abrir com" —,
//!   lida no `setup`;
//! - a **segunda instância**: com o app aberto, o novo processo entrega os argumentos a
//!   este e sai (`tauri-plugin-single-instance`), e o arquivo abre numa aba nova;
//! - o **arrastar e soltar** na janela, que o Rust recebe como evento da janela — o
//!   webview nunca vê o caminho.
//!
//! O estado nasce num plugin, antes do de segunda instância e da janela: quem abre cinco
//! PDFs de uma vez com o app fechado cria cinco processos, e quatro deles entregam o seu
//! arquivo enquanto a primeira janela ainda está subindo.
//!
//! A leitura dos anexos e a decisão do que é seguro fazer com eles são do núcleo
//! (`pdf-attachments`); aqui ficam o disco, os diálogos e o sistema.

mod about;
mod assembly;
mod attachment_report;
mod bookmarks;
mod changed_files;
mod closed_tabs;
mod closing;
mod default_app;
mod diagnostics;
mod documents;
mod error;
mod failure;
mod file_version;
mod fs_ops;
mod image_file;
mod ipc;
mod links;
mod logger;
mod memory;
mod navigation;
mod opened_copies;
mod placement;
mod reading;
mod recent;
mod saved_places;
mod saving;
mod search_budget;
mod session;
mod settings;
mod state;
mod stored_json;
mod text_export;
mod updates;
mod window;

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use tauri::plugin::TauriPlugin;
use tauri::webview::{PageLoadEvent, PageLoadPayload};
use tauri::{App, AppHandle, DragDropEvent, Manager as _, RunEvent, Runtime, Webview, Window, WindowEvent};

use crate::settings::Settings;
use crate::state::AppState;
use crate::updates::Updates;

/// Monta e roda o app; só volta quando ele fecha.
pub fn run() {
    logger::log_panics();
    let built = tauri::Builder::default()
        .plugin(state_plugin())
        .plugin(tauri_plugin_single_instance::init(on_second_instance))
        .plugin(logger::plugin())
        .plugin(navigation::guard())
        .plugin(tauri_plugin_dialog::init())
        // Só o Rust abre links: o script que o plugin poria na página para isso não entra.
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        .setup(|app| {
            if let Err(error) = setup(app) {
                stop(&error);
            }
            Ok(())
        })
        .on_window_event(on_window_event)
        .on_page_load(on_page_load)
        .invoke_handler(ipc::handler())
        .build(tauri::generate_context!());
    match built {
        Ok(app) => app.run(|app, event| {
            if matches!(event, RunEvent::Exit) {
                app.state::<AppState>().leave();
                fs_ops::discard_unfinished();
            }
        }),
        Err(error) => stop(&error),
    }
}

/// O app não pôde iniciar: diz por quê e encerra.
fn stop(error: &tauri::Error) -> ! {
    log::error!("the app failed to start: {error}");
    eprintln!("pdf-viewer: the app failed to start: {error}");
    failure::show(failure::of_startup(error));
    std::process::exit(1);
}

/// O plugin que cria o estado do app (vide o `//!` do módulo). O processo que só vai entregar
/// os argumentos à janela já aberta também passa por aqui, então nada disto toca no disco.
fn state_plugin<R: Runtime>() -> TauriPlugin<R> {
    tauri::plugin::Builder::new("app-state")
        .setup(|app, _| {
            let paths = app.path();
            if let Ok(dir) = paths.app_log_dir() {
                failure::set_log_dir(dir);
            }
            // Sem as pastas do perfil, o app ainda lê PDF; só não lembra de nada depois.
            let fallback = || std::env::temp_dir().join(&app.config().identifier);
            let config_dir = paths.app_config_dir().unwrap_or_else(|_| fallback());
            let cache_dir = paths.app_cache_dir().unwrap_or_else(|_| fallback());
            let mut state = AppState::new(&config_dir, cache_dir.join("opened"));
            state.updates = Arc::new(Updates::new(&config_dir, updates::is_available(app.config())));
            app.manage(state);
            Ok(())
        })
        .build()
}

fn setup<R: Runtime>(app: &App<R>) -> tauri::Result<()> {
    logger::log_versions(app.handle());
    if let Err(error) = updates::set_up(app.handle()) {
        log::warn!("could not set up the updates: {error}");
    }
    let state = app.state::<AppState>().inner().clone();
    clean_leftovers(&state);
    // Antes dos arquivos pedidos agora, que ficam depois das abas da última vez.
    if let Err(error) = state.begin_session() {
        log::warn!("could not restore the last session: {error}");
    }
    // Antes da janela, para a primeira aba já estar a caminho enquanto o WebView2 sobe.
    let cwd = std::env::current_dir().unwrap_or_default();
    let paths = document_paths(std::env::args_os().skip(1), &cwd);
    state.open_in_background(app.handle(), paths);

    // A janela nasce aqui, e não pela configuração, porque a falha de criá-la dali derruba o
    // processo sem dizer nada a ninguém.
    let settings = state
        .settings()
        .map_or_else(|_| Settings::default(), |mut settings| settings.current().clone());
    for config in &app.config().app.windows {
        window::create(app.handle(), config, &settings)?;
    }
    Ok(())
}

/// Limpa as cópias de anexo de uma sessão que não fechou direito. A lista é tirada antes de
/// esta sessão criar a primeira, e a leitura de cada uma não atrasa a janela.
fn clean_leftovers(state: &AppState) {
    let copies = Arc::clone(&state.opened_copies);
    let receipts = copies.receipts();
    if receipts.is_empty() {
        return;
    }
    let spawned = std::thread::Builder::new()
        .name("clean-copies".to_owned())
        .spawn(move || copies.clean(&receipts));
    if let Err(error) = spawned {
        log::warn!("could not clean the copies of the last session: {error}");
    }
}

/// Com o app aberto, o processo novo entrega os argumentos dele aqui e sai.
fn on_second_instance<R: Runtime>(app: &AppHandle<R>, argv: Vec<String>, cwd: String) {
    if let Some(window) = window::main(app) {
        // Melhor esforço: a janela que não volta ao foco continua recebendo a aba.
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
    let cwd = PathBuf::from(cwd);
    let paths = document_paths(argv.into_iter().skip(1).map(OsString::from), &cwd);
    app.state::<AppState>().open_in_background(app, paths);
}

fn on_window_event<R: Runtime>(window: &Window<R>, event: &WindowEvent) {
    match event {
        WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) => {
            let app = window.app_handle();
            app.state::<AppState>().open_in_background(app, paths.clone());
        }
        WindowEvent::CloseRequested { api, .. } => closing::on_close_requested(window, api),
        WindowEvent::ThemeChanged(_) => {
            if let Some(window) = window::main(window.app_handle()) {
                window::paint_background(&window);
            }
        }
        WindowEvent::Moved(_) | WindowEvent::Resized(_) => window::observe(window),
        _ => {}
    }
}

fn on_page_load<R: Runtime>(webview: &Webview<R>, payload: &PageLoadPayload<'_>) {
    match payload.event() {
        // A página que ouvia os avisos, se havia uma, não existe mais.
        PageLoadEvent::Started => webview.state::<AppState>().page_left(),
        PageLoadEvent::Finished => {
            if let Some(window) = window::main(webview.app_handle()) {
                window::reveal(&window);
            }
        }
    }
}

/// Os argumentos que são arquivos — os que começam com `-` são opções do runtime, não
/// documentos —, resolvidos contra a pasta de onde o processo foi chamado.
fn document_paths(args: impl Iterator<Item = OsString>, cwd: &Path) -> Vec<PathBuf> {
    args.filter(|arg| !arg.to_string_lossy().starts_with('-'))
        .map(|arg| cwd.join(arg))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::document_paths;
    use std::ffi::OsString;

    #[test]
    fn arguments_become_paths_relative_to_the_caller_folder() {
        let caller = std::env::temp_dir().join("Downloads");
        let absolute = std::env::temp_dir().join("abs").join("nota.pdf");
        let args = [
            OsString::from("contrato.pdf"),
            OsString::from("--flag"),
            absolute.clone().into_os_string(),
        ];
        let paths = document_paths(args.into_iter(), &caller);
        assert_eq!(paths, [caller.join("contrato.pdf"), absolute]);
    }

    /// Os plugins iniciam na ordem do registro, e o de segunda instância já atende quando
    /// inicia: registrado antes do estado, o arquivo que ele recebesse não teria aonde ir.
    #[test]
    fn the_state_exists_before_the_second_instance_is_served() -> Result<(), &'static str> {
        let source = include_str!("lib.rs");
        let (_, builder) = source.split_once("tauri::Builder::default()").ok_or("builder")?;
        let state = builder.find(".plugin(state_plugin())").ok_or("estado")?;
        let second_instance = builder
            .find("tauri_plugin_single_instance")
            .ok_or("segunda instância")?;
        assert!(state < second_instance);
        Ok(())
    }
}
