//! A janela principal: como ela nasce, e as cores que são do sistema e não da página.
//!
//! Ela nasce escondida e aparece quando a página termina de carregar, já com o tema escolhido:
//! mostrada antes, seria um retângulo branco. As preferências vão num script que roda antes de
//! tudo na página, porque uma pergunta ao Rust só teria resposta depois do primeiro desenho.
//!
//! O fundo e a barra de título seguem o mesmo tema. É pelo da janela que a página sabe se o
//! sistema está claro ou escuro (`prefers-color-scheme`).

use std::time::Duration;

use tauri::utils::config::WindowConfig;
use tauri::webview::WebviewWindowBuilder;
use tauri::window::Color;
use tauri::{AppHandle, Manager as _, Runtime, Theme, WebviewWindow};

use crate::settings::{Settings, ThemeChoice};

/// O fundo da página em cada tema, o `--bg` de `src/styles/tokens.css`: é ele que se vê
/// enquanto não há página para desenhar.
const DARK_BACKGROUND: Color = Color(0x0d, 0x08, 0x17, 0xff);
const LIGHT_BACKGROUND: Color = Color(0xf6, 0xf2, 0xfc, 0xff);

/// Quanto se espera pela página antes de mostrar a janela assim mesmo: vazia, ela ainda dá à
/// pessoa o que fechar.
const REVEAL_ANYWAY: Duration = Duration::from_secs(5);

/// A janela principal, se já existe.
pub fn main<R: Runtime>(app: &AppHandle<R>) -> Option<WebviewWindow<R>> {
    app.get_webview_window("main")
}

/// Cria a janela de `config`, ainda escondida (vide o `//!` do módulo).
///
/// # Errors
///
/// A falha do sistema em criar a janela ou o webview dela.
pub fn create<R: Runtime>(app: &AppHandle<R>, config: &WindowConfig, settings: &Settings) -> tauri::Result<()> {
    let window = WebviewWindowBuilder::from_config(app, config)?
        .visible(false)
        .theme(forced_theme(settings.appearance.theme))
        .initialization_script(startup_script(settings)?)
        .build()?;
    paint_background(&window);
    let watchdog = std::thread::Builder::new()
        .name("reveal-window".to_owned())
        .spawn(move || {
            std::thread::sleep(REVEAL_ANYWAY);
            reveal(&window);
        });
    if let Err(error) = watchdog {
        log::warn!("could not watch the window: {error}");
    }
    Ok(())
}

/// Mostra a janela, se ela ainda está escondida.
pub fn reveal<R: Runtime>(window: &WebviewWindow<R>) {
    if window.is_visible().unwrap_or(false) {
        return;
    }
    if let Err(error) = window.show().and_then(|()| window.set_focus()) {
        log::error!("could not show the window: {error}");
    }
}

/// Passa a janela para o tema escolhido.
pub fn apply_theme<R: Runtime>(window: &WebviewWindow<R>, choice: ThemeChoice) {
    if let Err(error) = window.set_theme(forced_theme(choice)) {
        log::warn!("could not change the window theme: {error}");
    }
    paint_background(window);
}

/// Pinta o fundo da janela com a cor do tema em vigor.
pub fn paint_background<R: Runtime>(window: &WebviewWindow<R>) {
    let color = match window.theme() {
        Ok(Theme::Light) => LIGHT_BACKGROUND,
        _ => DARK_BACKGROUND,
    };
    if let Err(error) = window.set_background_color(Some(color)) {
        log::warn!("could not paint the window background: {error}");
    }
}

/// O tema que a janela não tira do sistema.
const fn forced_theme(choice: ThemeChoice) -> Option<Theme> {
    match choice {
        ThemeChoice::System => None,
        ThemeChoice::Light => Some(Theme::Light),
        ThemeChoice::Dark => Some(Theme::Dark),
    }
}

/// O script que entrega as preferências à página antes de qualquer outro.
fn startup_script(settings: &Settings) -> Result<String, serde_json::Error> {
    // Todo JSON é uma expressão JavaScript, com o texto já escapado.
    Ok(format!(
        "window.startupSettings = {};",
        serde_json::to_string(settings)?
    ))
}

#[cfg(test)]
mod tests {
    use std::error::Error;

    use tauri::window::Color;

    use super::{DARK_BACKGROUND, LIGHT_BACKGROUND, startup_script};
    use crate::settings::Settings;

    #[test]
    fn the_window_has_the_colours_of_the_page() -> Result<(), Box<dyn Error>> {
        let tokens = include_str!("../../src/styles/tokens.css");
        let (dark, light) = tokens
            .split_once(":root[data-theme=\"light\"]")
            .ok_or("os dois temas nos tokens")?;
        for (theme, Color(red, green, blue, _)) in [(dark, DARK_BACKGROUND), (light, LIGHT_BACKGROUND)] {
            let token = format!("--bg: #{red:02x}{green:02x}{blue:02x};");
            assert!(theme.contains(&token), "{token}");
        }
        Ok(())
    }

    #[test]
    fn the_settings_go_to_the_page_as_one_statement() -> Result<(), Box<dyn Error>> {
        let script = startup_script(&Settings::default())?;
        let json = script
            .strip_prefix("window.startupSettings = ")
            .and_then(|rest| rest.strip_suffix(';'))
            .ok_or("uma atribuição")?;
        assert_eq!(serde_json::from_str::<Settings>(json)?, Settings::default());
        Ok(())
    }
}
