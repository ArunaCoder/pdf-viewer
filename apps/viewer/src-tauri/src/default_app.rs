//! O caminho para o Violeta virar o leitor padrão de PDF.
//!
//! No Windows, nenhum programa se faz padrão: ele se registra — trabalho do instalador, em
//! `installer/hooks.nsh` —, e a pessoa escolhe na tela do sistema. Daqui só se abre essa tela.

use tauri::{AppHandle, Runtime};
use tauri_plugin_opener::OpenerExt as _;

use crate::error::{IpcError, IpcErrorCode};

/// A página do Violeta em Configurações > Aplicativos padrão, pelo nome com que ele está em
/// `RegisteredApplications`. O Windows que não conhece o parâmetro mostra a lista inteira.
const DEFAULT_APPS_PAGE: &str = "ms-settings:defaultapps?registeredAppUser=Violeta%20PDF";

/// Abre a tela do Windows em que se escolhe o leitor padrão.
///
/// # Errors
///
/// [`IpcErrorCode::Io`], se o sistema não a abriu.
pub fn show_system_page<R: Runtime>(app: &AppHandle<R>) -> Result<(), IpcError> {
    app.opener()
        .open_url(DEFAULT_APPS_PAGE, None::<&str>)
        .map_err(|error| IpcError::new(IpcErrorCode::Io, format!("opening the default apps page: {error}")))
}

#[cfg(test)]
mod tests {
    use std::error::Error;

    use serde_json::Value;

    use super::DEFAULT_APPS_PAGE;

    /// O instalador registra o `productName`; com outro nome aqui, a página abriria vazia.
    #[test]
    fn the_page_is_the_one_of_the_registered_name() -> Result<(), Box<dyn Error>> {
        let config: Value = serde_json::from_str(include_str!("../tauri.conf.json"))?;
        let name = config
            .get("productName")
            .and_then(Value::as_str)
            .ok_or("a configuração tem o nome do produto")?;
        let page = DEFAULT_APPS_PAGE.replace("%20", " ");
        assert_eq!(page.rsplit_once('=').map(|(_, app)| app), Some(name));
        assert!(
            include_str!("../installer/hooks.nsh")
                .contains(r#"WriteRegStr SHCTX "Software\RegisteredApplications" "${PRODUCTNAME}""#),
            "o instalador registra o programa pelo nome do produto"
        );
        Ok(())
    }
}
