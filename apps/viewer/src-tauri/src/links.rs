//! Os links que saem do documento: para onde levam, o que se pergunta antes e o que chega ao
//! programa do sistema.
//!
//! O texto de um link é o autor do documento quem escreve, e não precisa ter nada a ver com o
//! endereço. Por isso a pergunta é nativa, feita daqui, com o site escrito à parte do resto do
//! endereço: o webview pede, e nada do que ele mande responde pela pessoa.
//!
//! - Só saem `http`, `https` e `mailto`: um `file:` ou um protocolo registrado por outro
//!   programa seria um jeito de o documento acioná-lo.
//! - O endereço é remontado antes de sair: sem usuário nem senha, que servem para disfarçar o
//!   site, e, no `mailto`, só com os campos de uma mensagem e sem caractere que o programa de
//!   e-mail possa ler como outra coisa que não o endereço.
//! - O site que a pessoa mandou abrir sem perguntar é guardado nas preferências, pelo nome
//!   exato. O link cujo texto mostra outro endereço pergunta sempre.

use tauri::{AppHandle, Emitter as _, Runtime, Url};
use tauri_plugin_dialog::{DialogExt as _, MessageDialogButtons, MessageDialogKind, MessageDialogResult};
use tauri_plugin_opener::OpenerExt as _;

use crate::error::{IpcError, IpcErrorCode};
use crate::settings::UpdateError;
use crate::state::AppState;
use crate::window;

/// O evento que conta à página uma preferência que mudou por aqui.
const SETTINGS_CHANGED_EVENT: &str = "settings-changed";

/// Quanto do endereço completo a pergunta mostra. O site vai inteiro, à parte.
const SHOWN_ADDRESS_CHARS: usize = 300;

/// Quanto do texto do link se lê à procura de um endereço.
const READ_LABEL_CHARS: usize = 2000;

const OPEN: &str = "Abrir";
const OPEN_ANYWAY: &str = "Abrir mesmo assim";
const ALWAYS_OPEN: &str = "Sempre abrir este site";
const DO_NOT_OPEN: &str = "Não abrir";
const CANCEL: &str = "Cancelar";

/// Um link que o app pode abrir fora dele.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExternalLink {
    address: String,
    target: Target,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Target {
    /// O nome do site, como a rede o conhece: em ASCII, para uma letra de outro alfabeto não
    /// se passar pela nossa.
    Site(String),
    /// Os destinatários da mensagem.
    Mail(Vec<String>),
}

impl ExternalLink {
    /// O link de `text`, se for de um esquema que o app abre fora dele.
    ///
    /// # Errors
    ///
    /// [`IpcErrorCode::UnsupportedLink`].
    pub fn parse(text: &str) -> Result<Self, IpcError> {
        let unsupported = || {
            IpcError::new(
                IpcErrorCode::UnsupportedLink,
                "the link scheme is not opened outside the app",
            )
        };
        let mut url = Url::parse(text.trim()).map_err(|_| unsupported())?;
        match url.scheme() {
            "http" | "https" => {
                url.set_username("")
                    .and_then(|()| url.set_password(None))
                    .map_err(|()| unsupported())?;
                let site = url.host_str().ok_or_else(unsupported)?.to_owned();
                Ok(Self {
                    address: url.into(),
                    target: Target::Site(site),
                })
            }
            "mailto" => Ok(mail(&url)),
            _ => Err(unsupported()),
        }
    }

    /// Se o link leva a um dos sites `trusted`. Uma mensagem de e-mail sempre pergunta.
    fn is_trusted(&self, trusted: &[String]) -> bool {
        matches!(&self.target, Target::Site(site) if trusted.contains(site))
    }

    /// O endereço que o texto do link mostra, quando não é o de para onde ele leva.
    fn disguise(&self, label: &str) -> Option<String> {
        let label: String = label.chars().take(READ_LABEL_CHARS).collect();
        // O endereço que quebra de linha no meio só se lê sem a quebra; a palavra que termina a
        // linha, só com ela.
        self.disguise_in(&label)
            .filter(|_| self.disguise_in(&label.replace(['\r', '\n'], "")).is_some())
    }

    fn disguise_in(&self, label: &str) -> Option<String> {
        let mut shown = addresses_in(label);
        let first = shown.next()?;
        let matches = |shown: &Shown| match (&self.target, &shown.mailbox) {
            (Target::Site(site), _) => same_site(&shown.site, site),
            (Target::Mail(to), Some(mailbox)) => to.iter().any(|address| address.eq_ignore_ascii_case(mailbox)),
            (Target::Mail(to), None) => to
                .iter()
                .filter_map(|address| address.rsplit_once('@'))
                .any(|(_, site)| same_site(&shown.site, site)),
        };
        if matches(&first) || shown.any(|other| matches(&other)) {
            None
        } else {
            Some(first.mailbox.unwrap_or(first.site))
        }
    }

    /// Os botões da pergunta. O primeiro é o do Enter, e no link disfarçado é o que não abre. O
    /// **último** é sempre o de desistir: fechar a janela e o Esc chegam como se fossem ele.
    fn buttons(&self, disguised: bool) -> MessageDialogButtons {
        let three = |first: &str, second: &str| {
            MessageDialogButtons::YesNoCancelCustom(first.to_owned(), second.to_owned(), CANCEL.to_owned())
        };
        match &self.target {
            _ if disguised => three(DO_NOT_OPEN, OPEN_ANYWAY),
            Target::Site(_) => three(OPEN, ALWAYS_OPEN),
            Target::Mail(_) => MessageDialogButtons::OkCancelCustom(OPEN.to_owned(), CANCEL.to_owned()),
        }
    }

    /// O que o botão `chosen` quer dizer; o que não se reconhece não abre nada.
    fn answer(&self, chosen: &MessageDialogResult) -> Answer {
        let MessageDialogResult::Custom(label) = chosen else {
            return Answer::No;
        };
        match (&self.target, label.as_str()) {
            (_, OPEN | OPEN_ANYWAY) => Answer::Once,
            (Target::Site(site), ALWAYS_OPEN) => Answer::Always(site.clone()),
            _ => Answer::No,
        }
    }

    /// O que se pergunta à pessoa.
    fn question(&self, disguise: Option<&str>) -> String {
        let mut text = String::new();
        if let Some(shown) = disguise {
            text.push_str("Atenção: o texto do link mostra um endereço e leva a outro.\n\nO texto mostra:\n");
            text.push_str(&shortened(shown));
            text.push_str("\n\n");
        }
        match &self.target {
            Target::Site(site) => {
                text.push_str("O link leva a este site:\n");
                text.push_str(site);
                text.push_str("\n\nEndereço completo:\n");
                text.push_str(&shortened(&self.address));
            }
            Target::Mail(to) if to.is_empty() => {
                text.push_str("O link começa uma mensagem no seu programa de e-mail, sem destinatário.");
            }
            Target::Mail(to) => {
                text.push_str("O link começa uma mensagem no seu programa de e-mail para:\n");
                text.push_str(&shortened(&to.join(", ")));
            }
        }
        text
    }
}

/// Abre o link `url`, que na página diz `label`, depois de perguntar — a menos que a pessoa já
/// tenha dispensado a pergunta para o site.
///
/// # Errors
///
/// O link que o app não abre, ou a falha do sistema em abri-lo.
pub fn follow<R: Runtime>(app: &AppHandle<R>, state: &AppState, url: &str, label: &str) -> Result<(), IpcError> {
    let link = ExternalLink::parse(url)?;
    let disguise = link.disguise(label);
    // Uma pergunta por vez: o clique duplo num link são dois pedidos.
    let Ok(_asking) = state.link_question.try_lock() else {
        return Ok(());
    };
    let trusted = state.current_settings()?.links.trusted_sites;
    if disguise.is_some() || !link.is_trusted(&trusted) {
        match ask(app, &link, disguise.as_deref()) {
            Answer::No => return Ok(()),
            Answer::Once => {}
            Answer::Always(site) => trust(app, state, site)?,
        }
    }
    app.opener()
        .open_url(&link.address, None::<&str>)
        .map_err(|error| IpcError::new(IpcErrorCode::Io, format!("opening a link: {error}")))
}

#[derive(Debug, PartialEq, Eq)]
enum Answer {
    No,
    Once,
    Always(String),
}

fn ask<R: Runtime>(app: &AppHandle<R>, link: &ExternalLink, disguise: Option<&str>) -> Answer {
    let kind = if disguise.is_some() {
        MessageDialogKind::Warning
    } else {
        MessageDialogKind::Info
    };
    let mut dialog = app
        .dialog()
        .message(link.question(disguise))
        .title("Abrir o link?")
        .kind(kind)
        .buttons(link.buttons(disguise.is_some()));
    if let Some(window) = window::main(app) {
        dialog = dialog.parent(&window);
    }
    link.answer(&dialog.blocking_show_with_result())
}

/// Deixa de perguntar para `site`. Não poder guardar isso não impede de abrir o link.
fn trust<R: Runtime>(app: &AppHandle<R>, state: &AppState, site: String) -> Result<(), IpcError> {
    let settings = {
        let mut settings = state.settings()?;
        match settings.trust_site(site) {
            Ok(()) => {}
            Err(UpdateError::NotSaved(error)) => log::warn!("could not save the trusted site: {error}"),
            Err(error @ UpdateError::Invalid(_)) => return Err(IpcError::internal(error.to_string())),
        }
        settings.current().clone()
    };
    if let Err(error) = app.emit(SETTINGS_CHANGED_EVENT, settings) {
        log::warn!("could not tell the webview about the settings: {error}");
    }
    Ok(())
}

/// Os campos de uma mensagem que um link pode preencher. Os outros são ignorados: há programa
/// de e-mail em que um deles anexa um arquivo do disco.
const MAIL_FIELDS: [&str; 5] = ["to", "cc", "bcc", "subject", "body"];

fn mail(url: &Url) -> ExternalLink {
    let path = plain(url.path());
    let fields: Vec<(String, String)> = url
        .query()
        .unwrap_or_default()
        .split('&')
        .filter_map(|field| field.split_once('='))
        .map(|(name, value)| (name.to_ascii_lowercase(), plain(value)))
        .filter(|(name, _)| MAIL_FIELDS.contains(&name.as_str()))
        .collect();
    let recipients = fields
        .iter()
        .filter(|(name, _)| matches!(name.as_str(), "to" | "cc" | "bcc"))
        .map(|(_, value)| value.as_str());
    let to = std::iter::once(path.as_str())
        .chain(recipients)
        .flat_map(|list| list.split(','))
        .filter(|address| !address.is_empty())
        .map(str::to_owned)
        .collect();
    let query: Vec<String> = fields.iter().map(|(name, value)| format!("{name}={value}")).collect();
    let separator = if query.is_empty() { "" } else { "?" };
    ExternalLink {
        address: format!("mailto:{path}{separator}{}", query.join("&")),
        target: Target::Mail(to),
    }
}

/// `text` só com o que um endereço de e-mail e um campo codificado usam; o resto vai
/// codificado. As aspas, o espaço e a barra invertida sairiam do endereço na linha de comando
/// do programa de e-mail.
fn plain(text: &str) -> String {
    let bytes: Vec<String> = text
        .bytes()
        .map(|byte| {
            if byte.is_ascii_alphanumeric() || b"%@.,;:!$'()*+-/?_~".contains(&byte) {
                char::from(byte).to_string()
            } else {
                format!("%{byte:02X}")
            }
        })
        .collect();
    bytes.concat()
}

fn shortened(text: &str) -> String {
    let mut chars = text.chars();
    let mut short: String = chars.by_ref().take(SHOWN_ADDRESS_CHARS).collect();
    if chars.next().is_some() {
        short.push('…');
    }
    short
}

/// Um endereço que o texto do link mostra.
struct Shown {
    site: String,
    /// O endereço inteiro, quando é de e-mail.
    mailbox: Option<String>,
}

/// O que em `text` uma pessoa leria como endereço de site ou de e-mail.
fn addresses_in(text: &str) -> impl Iterator<Item = Shown> + '_ {
    text.split_whitespace()
        .map(|word| word.trim_matches(|c: char| !c.is_alphanumeric()))
        .filter_map(shown_address)
}

fn shown_address(word: &str) -> Option<Shown> {
    let lower = word.to_lowercase();
    if let Some((_, rest)) = lower.split_once("://") {
        return site_of(rest).map(|site| Shown { site, mailbox: None });
    }
    if let Some((_, domain)) = lower.split_once('@') {
        let mailbox = plain(lower.strip_prefix("mailto:").unwrap_or(&lower));
        return site_of(domain).filter(|site| is_site_name(site)).map(|site| Shown {
            site,
            mailbox: Some(mailbox),
        });
    }
    site_of(&lower)
        .filter(|site| is_site_name(site))
        .map(|site| Shown { site, mailbox: None })
}

/// O site do endereço `rest`, já sem o esquema, na forma em que o link o traz.
fn site_of(rest: &str) -> Option<String> {
    let url = Url::parse(&format!("http://{rest}")).ok()?;
    url.host_str().map(str::to_owned)
}

/// Se o nome é de um site, e não de um arquivo: `edital.pdf` também tem um ponto no meio.
fn is_site_name(name: &str) -> bool {
    const ENDINGS: [&str; 10] = ["com", "org", "net", "gov", "edu", "mil", "int", "info", "biz", "br"];
    let labels: Vec<&str> = name.split('.').collect();
    let Some((last, others)) = labels.split_last() else {
        return false;
    };
    match others {
        [] => false,
        ["www", _, ..] => true,
        [_] => ENDINGS.contains(last),
        // `servico.gov.uk`: com três partes, a do país basta.
        [_, _, ..] => {
            ENDINGS.contains(last) || (last.len() == 2 && last.bytes().all(|byte| byte.is_ascii_alphabetic()))
        }
    }
}

/// Se os dois nomes são do mesmo site: iguais, ou um dentro do outro.
fn same_site(a: &str, b: &str) -> bool {
    let bare = |name: &str| name.strip_prefix("www.").unwrap_or(name).to_ascii_lowercase();
    let within = |inner: &str, outer: &str| {
        inner
            .strip_suffix(outer)
            .is_some_and(|rest| rest.is_empty() || rest.ends_with('.'))
    };
    let (a, b) = (bare(a), bare(b));
    within(&a, &b) || within(&b, &a)
}

#[cfg(test)]
mod tests {
    use std::assert_matches;
    use std::error::Error;

    use tauri_plugin_dialog::{MessageDialogButtons, MessageDialogResult};

    use super::{ALWAYS_OPEN, Answer, ExternalLink, OPEN_ANYWAY, Target};
    use crate::error::IpcErrorCode;

    type TestResult = Result<(), Box<dyn Error>>;

    #[test]
    fn only_web_and_mail_links_leave_the_app() {
        for url in [
            "https://example.com/a?b=1",
            "http://example.com",
            "mailto:ana@example.com",
            "  HTTPS://EXAMPLE.COM ",
        ] {
            assert!(ExternalLink::parse(url).is_ok(), "{url} abre");
        }
        for url in [
            "file:///C:/Windows/System32/calc.exe",
            "ms-msdt:/id PCWDiagnostic",
            "search-ms:query=x",
            "javascript:alert(1)",
            "\\\\servidor\\share\\x.exe",
            "",
        ] {
            assert_matches!(ExternalLink::parse(url), Err(error) if error.code == IpcErrorCode::UnsupportedLink, "{url} não abre");
        }
    }

    #[test]
    fn the_site_is_named_as_the_network_knows_it() -> TestResult {
        for (url, site, address) in [
            (
                "https://www.banco.com.br@exemplo.net/entrar",
                "exemplo.net",
                "https://exemplo.net/entrar",
            ),
            (
                "http://b\u{430}nco.com.br",
                "xn--bnco-53d.com.br",
                "http://xn--bnco-53d.com.br/",
            ),
            ("http://127.0.0.1:8080/x", "127.0.0.1", "http://127.0.0.1:8080/x"),
        ] {
            let link = ExternalLink::parse(url)?;
            assert_eq!(link.target, Target::Site(site.to_owned()));
            assert_eq!(link.address, address);
        }
        Ok(())
    }

    #[test]
    fn a_mail_link_carries_only_a_message() -> TestResult {
        for (url, address, to) in [
            ("mailto:ana@x.com", "mailto:ana@x.com", vec!["ana@x.com"]),
            (
                "mailto:ana@x.com,bia@x.com?CC=caio@x.com&subject=Of%C3%ADcio%2010&body=a+b%0Ac",
                "mailto:ana@x.com,bia@x.com?cc=caio@x.com&subject=Of%C3%ADcio%2010&body=a+b%0Ac",
                vec!["ana@x.com", "bia@x.com", "caio@x.com"],
            ),
            (
                "mailto:ana@x.com\" /x <y>\\z?subject=a \"b\"",
                "mailto:ana@x.com%22%20/x%20%3Cy%3E%5Cz?subject=a%20%22b%22",
                vec!["ana@x.com%22%20/x%20%3Cy%3E%5Cz"],
            ),
            (
                "mailto:?attach=C:/x.txt&Attachment=y&subject=oi",
                "mailto:?subject=oi",
                Vec::new(),
            ),
        ] {
            let link = ExternalLink::parse(url)?;
            assert_eq!(link.address, address);
            let to: Vec<String> = to.into_iter().map(str::to_owned).collect();
            assert_eq!(link.target, Target::Mail(to), "{url}");
        }
        Ok(())
    }

    #[test]
    fn a_trusted_site_is_trusted_by_its_exact_name() -> TestResult {
        let trusted = ["exemplo.net".to_owned()];
        for (url, expected) in [
            ("https://EXEMPLO.net/a", true),
            ("https://conta.exemplo.net", false),
            ("https://exemplo.net.outro.com", false),
            ("https://exemplo.net@outro.com", false),
            ("mailto:ana@exemplo.net", false),
        ] {
            assert_eq!(ExternalLink::parse(url)?.is_trusted(&trusted), expected, "{url}");
        }
        Ok(())
    }

    #[test]
    fn the_text_that_shows_another_address_is_a_disguise() -> TestResult {
        for (label, url, shown) in [
            (
                "https://www.banco.com.br/conta",
                "https://exemplo.net",
                "www.banco.com.br",
            ),
            (
                "Acesse www.banco.com.br.",
                "https://banco.com.br.exemplo.net",
                "www.banco.com.br",
            ),
            ("(gov.br)", "https://exemplo.net/gov.br", "gov.br"),
            ("servico.gov.uk/x", "https://exemplo.net", "servico.gov.uk"),
            ("ana@banco.com.br", "https://exemplo.net", "ana@banco.com.br"),
            ("ana@banco.com.br", "mailto:ana@exemplo.net", "ana@banco.com.br"),
            ("bia@banco.com.br", "mailto:ana@banco.com.br", "bia@banco.com.br"),
            ("banco.com.br", "https://outrobanco.com.br", "banco.com.br"),
            ("banco.com.br", "https://b\u{430}nco.com.br", "banco.com.br"),
        ] {
            let link = ExternalLink::parse(url)?;
            assert_eq!(link.disguise(label).as_deref(), Some(shown), "{label} → {url}");
        }
        Ok(())
    }

    #[test]
    fn the_text_that_shows_the_same_site_or_none_is_not() -> TestResult {
        for (label, url) in [
            ("", "https://exemplo.net"),
            ("clique aqui", "https://exemplo.net"),
            ("edital.pdf", "https://exemplo.net/edital.pdf"),
            ("Lei nº 4.320, art. 1.º", "https://exemplo.net"),
            ("www.exemplo.com.br", "https://exemplo.com.br/a"),
            ("exemplo.com.br", "https://conta.exemplo.com.br"),
            ("HTTPS://EXEMPLO.COM.BR/A", "https://exemplo.com.br/a"),
            // O endereço que continua na linha de baixo.
            ("https://www.exem\nplo.com.br/a", "https://www.exemplo.com.br/a"),
            ("veja o site\nwww.exemplo.com.br", "https://www.exemplo.com.br"),
            ("Ana@Exemplo.com.br", "mailto:ana@exemplo.com.br"),
            ("exemplo.com.br", "mailto:ana@exemplo.com.br"),
            ("contato@exemplo.com.br", "https://exemplo.com.br/contato"),
        ] {
            let link = ExternalLink::parse(url)?;
            assert_eq!(link.disguise(label), None, "{label} → {url}");
        }
        Ok(())
    }

    #[test]
    fn giving_up_never_opens_and_the_disguise_opens_only_on_purpose() -> TestResult {
        let chosen = |label: &str| MessageDialogResult::Custom(label.to_owned());
        for url in ["https://exemplo.net", "mailto:ana@exemplo.net"] {
            let link = ExternalLink::parse(url)?;
            for disguised in [false, true] {
                let (first, last) = match link.buttons(disguised) {
                    MessageDialogButtons::YesNoCancelCustom(first, _, last)
                    | MessageDialogButtons::OkCancelCustom(first, last) => (first, last),
                    other => return Err(format!("{other:?}").into()),
                };
                // O plugin de diálogo devolve o rótulo do último botão para o Esc.
                assert_eq!(link.answer(&chosen(&last)), Answer::No, "{url}, {disguised}");
                assert_eq!(link.answer(&MessageDialogResult::Cancel), Answer::No);
                let expected = if disguised { Answer::No } else { Answer::Once };
                assert_eq!(link.answer(&chosen(&first)), expected, "o Enter, {url}, {disguised}");
            }
            assert_eq!(link.answer(&chosen(OPEN_ANYWAY)), Answer::Once);
        }
        let site = ExternalLink::parse("https://exemplo.net")?;
        assert_eq!(
            site.answer(&chosen(ALWAYS_OPEN)),
            Answer::Always("exemplo.net".to_owned())
        );
        Ok(())
    }

    #[test]
    fn the_question_names_the_site_apart_from_the_address() -> TestResult {
        let link = ExternalLink::parse(&format!("https://exemplo.net/{}", "a".repeat(500)))?;
        let question = link.question(None);
        assert!(question.starts_with("O link leva a este site:\nexemplo.net\n\nEndereço completo:\nhttps://"));
        assert!(
            question.ends_with("aaa…"),
            "o endereço enorme não empurra o resto para fora"
        );
        assert!(link.question(Some("banco.com.br")).starts_with("Atenção"));
        Ok(())
    }
}
