//! A guarda de navegação: nenhum webview sai da página do próprio app.
//!
//! **A CSP não cobre isto.** Ela governa o que a página carrega, não para onde a janela
//! vai. Um PDF é documento hostil cheio de links, e o pdf.js os desenha como `<a href>`:
//! um clique que escapasse do tratamento do webview trocaria a janela do app por uma
//! página de fora, com o título e o ícone do app. Os links externos são abertos pelo Rust,
//! no navegador do sistema (`open_external_link`), e a navegação da janela é recusada.
//!
//! A página do app também é um endereço que um link pode ter, e ir para ela é recarregar:
//! o que a página anterior tinha por salvar vai embora com ela. Com algo por salvar, nem essa
//! navegação passa. Sem nada, ela é aceita, porque daqui não se distingue o link da recarga de
//! uma página que falhou, que é o que devolve as abas (`state::AppState::start_session`).
//!
//! **Um plugin, e não um handler por janela**: o `on_navigation` de plugin vale para todo
//! webview, inclusive o de janela que nascer depois. O `window.open` fica recusado por
//! omissão — sem `on_new_window` no builder, a `wry` não abre nada.

use tauri::plugin::{Builder, TauriPlugin};
use tauri::{Manager as _, Runtime, Url};

use crate::state::AppState;

const PLUGIN_NAME: &str = "navigation-guard";

/// O plugin que recusa toda navegação para fora da página do app, e também a recarga que
/// perderia o que está por salvar.
///
/// A origem do `devUrl` só vale no build de `tauri dev` (`cfg(dev)`): no instalado, um
/// servidor qualquer na porta de desenvolvimento não é o app.
#[must_use]
pub fn guard<R: Runtime>() -> TauriPlugin<R> {
    Builder::new(PLUGIN_NAME)
        .on_navigation(|webview, url| {
            let config = webview.app_handle().config();
            let dev_url = if cfg!(dev) { config.build.dev_url.as_ref() } else { None };
            let has_unsaved = webview
                .try_state::<AppState>()
                .is_some_and(|state| state.closing.has_unsaved());
            let allowed = may_navigate(url, dev_url, has_unsaved);
            if !allowed {
                // Só a origem: a URL inteira pode carregar dado do documento na query.
                log::warn!("blocked a window navigation, to {}", url.origin().ascii_serialization());
            }
            allowed
        })
        .build()
}

/// Se a janela pode ir para `url`. O servidor de desenvolvimento recarrega a página sozinho,
/// a cada arquivo editado, e o que se perde ali é de quem está desenvolvendo.
fn may_navigate(url: &Url, dev_url: Option<&Url>, has_unsaved: bool) -> bool {
    is_dev_url(url, dev_url) || (is_bundled_page(url) && !has_unsaved)
}

/// Se `url` é da origem inteira de `dev_url`: esquema, host e porta, comparados pelo parser,
/// nunca por prefixo de texto.
fn is_dev_url(url: &Url, dev_url: Option<&Url>) -> bool {
    dev_url.is_some_and(|dev| dev.origin() == url.origin())
}

/// Se `url` é a página empacotada, servida por `tauri://localhost` (no Windows,
/// `http(s)://tauri.localhost`).
///
/// Ela é uma só. Os outros endereços da mesma origem são os arquivos dela — script, estilo,
/// fonte —, e ir para um deles deixaria a janela sem o app.
fn is_bundled_page(url: &Url) -> bool {
    let host = match url.scheme() {
        "http" | "https" => Some("tauri.localhost"),
        "tauri" => Some("localhost"),
        _ => None,
    };
    host.is_some() && url.host_str() == host && url.port().is_none() && matches!(url.path(), "" | "/" | "/index.html")
}

#[cfg(test)]
mod tests {
    use std::error::Error;

    use tauri::Url;

    use super::may_navigate;

    type TestResult = Result<(), Box<dyn Error>>;

    fn allowed(url: &str, dev_url: Option<&str>) -> Result<bool, Box<dyn Error>> {
        let dev_url = dev_url.map(Url::parse).transpose()?;
        Ok(may_navigate(&Url::parse(url)?, dev_url.as_ref(), false))
    }

    #[test]
    fn only_the_bundled_page_is_the_app() -> TestResult {
        for url in [
            "http://tauri.localhost/index.html",
            "https://tauri.localhost/",
            "tauri://localhost",
            "tauri://localhost/",
        ] {
            assert!(allowed(url, None)?, "{url} é o app");
        }
        for url in [
            "http://tauri.localhost:8080/",
            "http://tauri.localhost/pdfjs/cmaps/Adobe-Japan1-0.bcmap",
            "http://tauri.localhost.evil.example/",
            "http://evil.example/tauri.localhost",
            "file:///C:/Users/ana/Documents/senhas.html",
            "javascript:alert(1)",
        ] {
            assert!(!allowed(url, None)?, "{url} não é o app");
        }
        Ok(())
    }

    #[test]
    fn the_dev_origin_counts_only_when_given_and_whole() -> TestResult {
        let dev = Some("http://localhost:1430");
        assert!(allowed("http://localhost:1430/index.html", dev)?);
        assert!(!allowed("http://localhost:1430/", None)?, "fora do `tauri dev`, não");
        assert!(!allowed("http://localhost:8080/", dev)?, "outra porta é outra origem");
        assert!(
            !allowed("https://localhost:1430/", dev)?,
            "outro esquema é outra origem"
        );
        Ok(())
    }
    #[test]
    fn a_reload_never_takes_unsaved_work_with_it() -> TestResult {
        let page = Url::parse("http://tauri.localhost/")?;
        assert!(may_navigate(&page, None, false), "a página que falhou recarrega");
        assert!(!may_navigate(&page, None, true));

        let dev = Url::parse("http://localhost:1430/")?;
        assert!(may_navigate(&dev, Some(&dev), true), "o servidor de desenvolvimento");
        assert!(!may_navigate(&dev, None, true));
        Ok(())
    }
}
