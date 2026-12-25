//! A mensagem de quando não há janela para dar mensagem: o app que não iniciou, ou que
//! parou. No instalado não existe console, e sem isto a pessoa clica no ícone e nada
//! acontece.
//!
//! O texto diz o que fazer, em português; o erro do sistema, em inglês, fica no log.
//!
//! # Fora do Windows, só o log
//!
//! No Windows a caixa é a do próprio sistema, que não depende de nada do app. No Linux, onde
//! ele só roda em desenvolvimento, o `rfd` a desenha com o GTK numa thread dele, e ela não
//! aparece: o laço de eventos do GTK é um só por processo e já pertence à thread principal,
//! que está parada à espera da caixa. O app fica preso ali, com o motivo já no log.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

static LOG_DIR: OnceLock<PathBuf> = OnceLock::new();

/// O que impediu o app de continuar.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Failure {
    /// O `WebView2`, que desenha a janela, não está instalado ou não respondeu.
    WebView,
    /// Outra parte do app não iniciou.
    Startup,
    /// O app parou por um erro interno.
    Crash,
}

/// A falha que `error` representa na partida.
pub const fn of_startup(error: &tauri::Error) -> Failure {
    match error {
        tauri::Error::Runtime(_) => Failure::WebView,
        _ => Failure::Startup,
    }
}

/// Guarda onde o log mora, para a mensagem dizer.
pub fn set_log_dir(dir: PathBuf) {
    // A pasta não muda durante o processo: a primeira vale.
    let _ = LOG_DIR.set(dir);
}

/// Mostra a mensagem e espera a pessoa fechá-la.
///
/// A caixa roda numa thread própria: na da janela, ela processaria as mensagens de um app
/// que está no meio de uma falha.
pub fn show(failure: Failure) {
    let text = message(failure, LOG_DIR.get().map(PathBuf::as_path));
    let shown = std::thread::Builder::new()
        .name("failure-message".to_owned())
        .spawn(move || {
            rfd::MessageDialog::new()
                .set_level(rfd::MessageLevel::Error)
                .set_title("Violeta PDF")
                .set_description(text)
                .show()
        });
    if let Ok(dialog) = shown {
        // Nada a fazer se nem a mensagem abriu: a falha já está no log.
        let _ = dialog.join();
    }
}

fn message(failure: Failure, log_dir: Option<&Path>) -> String {
    let explanation = match failure {
        Failure::WebView => {
            "O Violeta PDF não conseguiu abrir a janela.\n\n\
             Ele usa o Microsoft Edge WebView2, um componente do Windows que está faltando ou não \
             respondeu. Instale a versão atual em \
             https://developer.microsoft.com/microsoft-edge/webview2 e abra o Violeta de novo. Num \
             computador da empresa, peça ao suporte de TI."
        }
        Failure::Startup => {
            "O Violeta PDF não conseguiu iniciar.\n\n\
             Reinicie o computador e tente de novo. Se continuar, reinstale o Violeta: seus \
             arquivos não são afetados."
        }
        Failure::Crash => {
            "O Violeta PDF encontrou um erro e precisa fechar.\n\n\
             Seus arquivos PDF não foram alterados. Abra o Violeta de novo para continuar."
        }
    };
    log_dir.map_or_else(
        || explanation.to_owned(),
        |dir| {
            format!(
                "{explanation}\n\nPara pedir ajuda, envie o registro que está em:\n{}",
                dir.display()
            )
        },
    )
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::{Failure, message, of_startup};

    #[test]
    fn the_startup_failure_says_what_to_do_and_where_the_log_is() {
        let failure = of_startup(&tauri::Error::WindowLabelAlreadyExists("main".to_owned()));
        assert_eq!(failure, Failure::Startup);
        let text = message(failure, Some(Path::new("C:\\logs")));
        assert!(text.contains("reinstale o Violeta"));
        assert!(text.ends_with("C:\\logs"));
    }

    #[test]
    fn the_missing_webview_says_where_to_get_it() {
        let text = message(Failure::WebView, None);
        assert!(text.contains("https://developer.microsoft.com/microsoft-edge/webview2"));
        assert!(!text.contains("registro"), "sem pasta de log, não há o que enviar");
    }
}
