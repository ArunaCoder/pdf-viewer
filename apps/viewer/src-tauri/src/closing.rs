//! O fechamento da janela com alterações por salvar.
//!
//! Quem sabe salvar é o webview, que tem o formulário preenchido; quem fecha a janela é o
//! Rust, porque um webview travado não pode prender o app aberto. O acordo entre os dois:
//!
//! 1. o webview avisa de cada documento que passa a ter, ou deixa de ter, alteração por
//!    salvar (`set_unsaved`). Sem nenhuma, a janela fecha na hora, sem consultar ninguém;
//! 2. havendo alguma, o pedido de fechar é recusado e vira a pergunta
//!    [`CLOSE_REQUESTED_EVENT`]. O webview responde logo que a recebe (`acknowledge_close`) e
//!    só depois conversa com a pessoa, pelo tempo que ela quiser; decidido, chama
//!    `close_window`;
//! 3. sem resposta em [`ANSWER_TIMEOUT`], o webview não está atendendo, e a pergunta é feita
//!    por um diálogo do sistema, que não depende dele.

use std::collections::HashSet;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use tauri::{CloseRequestApi, Emitter as _, Manager as _, Runtime, Window};
use tauri_plugin_dialog::{DialogExt as _, MessageDialogButtons, MessageDialogKind};

use crate::documents::DocumentId;
use crate::state::AppState;

/// O evento que pede ao webview para tratar o que está por salvar e fechar a janela.
pub const CLOSE_REQUESTED_EVENT: &str = "close-requested";

/// Quanto o webview tem para dizer que recebeu a pergunta. Ele responde antes de fazer
/// qualquer outra coisa, então só um travamento, ou uma página muito pesada, leva tanto.
const ANSWER_TIMEOUT: Duration = Duration::from_secs(5);

/// O que está por salvar e a pergunta em aberto. Clonar é barato, e os clones são o mesmo.
#[derive(Debug, Clone, Default)]
pub struct Closing(Arc<Mutex<Gate>>);

#[derive(Debug, Default)]
struct Gate {
    unsaved: HashSet<DocumentId>,
    /// A pergunta que o webview ainda não disse ter recebido.
    unanswered: Option<u64>,
    asked: u64,
}

/// O que fazer com um pedido de fechar a janela.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Decision {
    /// Nada a perder: a janela fecha.
    Close,
    /// Fazer ao webview a pergunta deste número.
    Ask(u64),
    /// Já há uma pergunta sem resposta, e o prazo dela está correndo.
    Wait,
}

impl Closing {
    /// Registra se o documento `id` tem alteração por salvar.
    pub fn set_unsaved(&self, id: DocumentId, unsaved: bool) {
        let mut gate = self.gate();
        if unsaved {
            gate.unsaved.insert(id);
        } else {
            gate.unsaved.remove(&id);
        }
    }

    /// Se algum documento tem alteração por salvar.
    pub fn has_unsaved(&self) -> bool {
        !self.gate().unsaved.is_empty()
    }

    /// Uma página acabou de subir, com os documentos como estão em arquivo. As alterações
    /// eram da página anterior, se havia uma: perguntar por elas seria perguntar pelo que já
    /// não existe.
    pub fn page_arrived(&self) {
        let mut gate = self.gate();
        gate.unsaved.clear();
        gate.unanswered = None;
    }

    /// O webview recebeu a pergunta e está cuidando dela.
    pub fn acknowledge(&self) {
        self.gate().unanswered = None;
    }

    fn request(&self) -> Decision {
        let mut gate = self.gate();
        if gate.unsaved.is_empty() {
            return Decision::Close;
        }
        if gate.unanswered.is_some() {
            return Decision::Wait;
        }
        gate.asked += 1;
        gate.unanswered = Some(gate.asked);
        Decision::Ask(gate.asked)
    }

    fn is_unanswered(&self, question: u64) -> bool {
        self.gate().unanswered == Some(question)
    }

    /// Os dados são um conjunto e dois números, coerentes a cada instrução: a trava
    /// envenenada não os estraga, e recusar aqui prenderia a janela aberta.
    fn gate(&self) -> MutexGuard<'_, Gate> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Trata o pedido de fechar a janela (vide o `//!` do módulo).
pub fn on_close_requested<R: Runtime>(window: &Window<R>, api: &CloseRequestApi) {
    let Some(state) = window.try_state::<AppState>() else {
        return;
    };
    let closing = state.closing.clone();
    match closing.request() {
        Decision::Close => {}
        Decision::Wait => api.prevent_close(),
        Decision::Ask(question) => {
            api.prevent_close();
            if let Err(error) = window.emit(CLOSE_REQUESTED_EVENT, ()) {
                log::error!("could not ask the webview about unsaved changes: {error}");
            }
            watch(window.clone(), &closing, question);
        }
    }
}

/// Espera a resposta do webview fora da thread da janela e, sem ela, pergunta à pessoa.
fn watch<R: Runtime>(window: Window<R>, closing: &Closing, question: u64) {
    let waiting = closing.clone();
    let spawned = std::thread::Builder::new()
        .name("close-watchdog".to_owned())
        .spawn(move || {
            std::thread::sleep(ANSWER_TIMEOUT);
            if !waiting.is_unanswered(question) {
                return;
            }
            log::warn!("the webview did not answer the close request");
            if ask_natively(&window) {
                if let Err(error) = window.destroy() {
                    log::error!("could not close the window: {error}");
                }
            } else {
                // O próximo pedido de fechar volta a perguntar ao webview.
                waiting.acknowledge();
            }
        });
    if let Err(error) = spawned {
        log::error!("could not watch the close request: {error}");
        closing.acknowledge();
    }
}

fn ask_natively<R: Runtime>(window: &Window<R>) -> bool {
    window
        .dialog()
        .message(
            "O Violeta PDF não está respondendo, e há alterações que ainda não foram salvas.\n\n\
             Você pode esperar mais um pouco ou fechar agora e perder essas alterações.",
        )
        .title("Fechar sem salvar?")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Fechar sem salvar".to_owned(),
            "Esperar".to_owned(),
        ))
        .parent(window)
        .blocking_show()
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::{Closing, Decision};
    use crate::error::IpcError;
    use crate::state::AppState;

    #[test]
    fn without_unsaved_changes_the_window_just_closes() {
        let closing = Closing::default();
        assert_eq!(closing.request(), Decision::Close);
        closing.set_unsaved(1, true);
        closing.set_unsaved(2, true);
        closing.set_unsaved(1, false);
        assert_eq!(closing.request(), Decision::Ask(1), "o 2 ainda não foi salvo");
        closing.acknowledge();
        closing.set_unsaved(2, false);
        assert_eq!(closing.request(), Decision::Close);
    }

    #[test]
    fn a_webview_that_answers_is_asked_again_on_every_request() {
        let closing = Closing::default();
        closing.set_unsaved(1, true);
        assert_eq!(closing.request(), Decision::Ask(1));
        closing.acknowledge();
        assert!(!closing.is_unanswered(1), "o prazo não vira diálogo do sistema");
        assert_eq!(
            closing.request(),
            Decision::Ask(2),
            "se ele travou depois de responder, um pedido novo descobre"
        );
        assert!(closing.is_unanswered(2));
    }

    #[test]
    fn a_page_that_reloads_leaves_nothing_to_ask_about() -> Result<(), IpcError> {
        // Nada disto vai ao disco.
        let state = AppState::new(PathBuf::from("recent.json"), PathBuf::from("opened"));
        let closing = state.closing.clone();
        closing.set_unsaved(1, true);
        assert_eq!(closing.request(), Decision::Ask(1));
        state.start_session()?;
        assert!(!closing.is_unanswered(1), "a página que responderia não existe mais");
        assert_eq!(closing.request(), Decision::Close);

        closing.set_unsaved(1, true);
        assert_eq!(
            closing.request(),
            Decision::Ask(2),
            "a página nova também segura a janela"
        );
        Ok(())
    }

    #[test]
    fn insisting_while_the_webview_is_silent_does_not_pile_up_questions() {
        let closing = Closing::default();
        closing.set_unsaved(1, true);
        assert_eq!(closing.request(), Decision::Ask(1));
        assert_eq!(closing.request(), Decision::Wait);
        assert!(closing.is_unanswered(1), "o prazo da primeira continua correndo");
        // A pessoa escolheu esperar no diálogo do sistema.
        closing.acknowledge();
        assert_eq!(closing.request(), Decision::Ask(2));
    }
}
