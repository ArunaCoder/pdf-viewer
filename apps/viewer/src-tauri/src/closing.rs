//! O fechamento da janela com alterações por salvar, ou com um arquivo sendo gravado.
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
//!
//! O arquivo que está sendo gravado segura a janela do mesmo jeito: o processo que sai leva
//! junto a gravação, seja ela a do documento, a de uma cópia ou a dos anexos. Todo comando que
//! grava um arquivo da pessoa o declara com [`Closing::writing`]. A gravação curta só atrasa um
//! instante o fechamento; a longa vira uma pergunta, que diz o que está sendo gravado; e a que
//! falha nesse meio-tempo deixa a janela aberta, para o aviso dela ser lido.

use std::collections::{BTreeMap, HashSet};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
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

/// Quanto o fechamento espera calado pelo que está sendo gravado antes de perguntar.
const WRITING_PATIENCE: Duration = Duration::from_millis(1500);

/// O que está por salvar, o que está sendo gravado e a pergunta em aberto. Clonar é barato, e
/// os clones são o mesmo.
#[derive(Debug, Clone, Default)]
pub struct Closing(Arc<Shared>);

#[derive(Debug, Default)]
struct Shared {
    gate: Mutex<Gate>,
    /// Uma gravação terminou.
    write_ended: Condvar,
}

#[derive(Debug, Default)]
struct Gate {
    unsaved: HashSet<DocumentId>,
    /// O que está sendo gravado, pelo nome que a pessoa reconhece.
    writing: BTreeMap<u64, String>,
    /// Quantas gravações já começaram: a conta dá o número de cada uma.
    writes: u64,
    /// Quantas não terminaram bem.
    failures: u64,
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

/// Um arquivo sendo gravado, do começo ao fim da gravação. O que é descartado sem
/// [`Writing::done`] conta como falha.
#[derive(Debug)]
pub struct Writing {
    closing: Closing,
    number: u64,
    is_done: bool,
}

impl Writing {
    /// Está tudo no disco.
    pub fn done(mut self) {
        self.is_done = true;
    }
}

impl Drop for Writing {
    fn drop(&mut self) {
        let mut gate = self.closing.gate();
        gate.writing.remove(&self.number);
        gate.failures += u64::from(!self.is_done);
        drop(gate);
        self.closing.0.write_ended.notify_all();
    }
}

/// O que o fechamento encontra do que estava sendo gravado.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Writes {
    /// Não há nada sendo gravado.
    None,
    /// O que havia terminou enquanto se esperava.
    Finished,
    /// O que havia terminou, e nem tudo foi gravado.
    Failed,
    /// Isto ainda está sendo gravado.
    Running(Vec<String>),
}

impl Closing {
    /// Registra que `what` está sendo gravado, até o que é devolvido ser descartado.
    pub fn writing(&self, what: impl Into<String>) -> Writing {
        let mut gate = self.gate();
        gate.writes += 1;
        let number = gate.writes;
        gate.writing.insert(number, what.into());
        drop(gate);
        Writing {
            closing: self.clone(),
            number,
            is_done: false,
        }
    }

    /// Espera um instante pelo que está sendo gravado, e diz como ficou.
    pub fn settle_writes(&self) -> Writes {
        self.wait_for_writes(WRITING_PATIENCE)
    }

    fn wait_for_writes(&self, patience: Duration) -> Writes {
        let failures = {
            let gate = self.gate();
            if gate.writing.is_empty() {
                return Writes::None;
            }
            gate.failures
        };
        let (gate, _) = self
            .0
            .write_ended
            .wait_timeout_while(self.gate(), patience, |gate| !gate.writing.is_empty())
            .unwrap_or_else(PoisonError::into_inner);
        let running: Vec<String> = gate.writing.values().cloned().collect();
        let has_failed = gate.failures > failures;
        drop(gate);
        if !running.is_empty() {
            Writes::Running(running)
        } else if has_failed {
            Writes::Failed
        } else {
            Writes::Finished
        }
    }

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
        if gate.has_nothing_to_lose() {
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

    /// Os dados são conjuntos e números, coerentes a cada instrução: a trava envenenada não os
    /// estraga, e recusar aqui prenderia a janela aberta.
    fn gate(&self) -> MutexGuard<'_, Gate> {
        self.0.gate.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Gate {
    fn has_nothing_to_lose(&self) -> bool {
        self.unsaved.is_empty() && self.writing.is_empty()
    }

    /// A pergunta do sistema, quando o webview não responde à dele; `None` se não há mais o que
    /// perguntar.
    fn native_question(&self) -> Option<String> {
        if self.has_nothing_to_lose() {
            return None;
        }
        let mut lost = Vec::new();
        if !self.unsaved.is_empty() {
            lost.push("Há alterações que ainda não foram salvas.".to_owned());
        }
        if !self.writing.is_empty() {
            let names: Vec<&str> = self.writing.values().map(String::as_str).collect();
            lost.push(format!("Ainda está sendo gravado: {}.", names.join(", ")));
        }
        Some(format!(
            "O Violeta PDF não está respondendo.\n\n{}\n\n\
             Você pode esperar mais um pouco ou fechar agora e perder o que falta.",
            lost.join("\n")
        ))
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
            // Numa instrução própria: a trava não pode ficar presa enquanto a pessoa decide.
            let question = waiting.gate().native_question();
            if question.is_none_or(|question| ask_natively(&window, question)) {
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

fn ask_natively<R: Runtime>(window: &Window<R>, question: String) -> bool {
    window
        .dialog()
        .message(question)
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
    use std::time::Duration;

    use super::{Closing, Decision, Writes};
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
    fn a_file_being_written_holds_the_window_and_is_named() {
        let closing = Closing::default();
        let writing = closing.writing("contrato.pdf");
        assert_eq!(
            closing.request(),
            Decision::Ask(1),
            "nada por salvar, mas algo a perder"
        );
        assert_eq!(
            closing.wait_for_writes(Duration::ZERO),
            Writes::Running(vec!["contrato.pdf".to_owned()])
        );
        let question = closing.gate().native_question();
        assert!(question.is_some_and(|text| text.contains("contrato.pdf")));
        // Recarregar a página não interrompe o que o Rust está gravando.
        closing.page_arrived();
        assert_eq!(closing.request(), Decision::Ask(2));

        writing.done();
        assert_eq!(closing.wait_for_writes(Duration::ZERO), Writes::None);
        assert_eq!(closing.gate().native_question(), None);
    }

    #[test]
    fn closing_waits_for_the_write_and_knows_how_it_ended() {
        let closing = Closing::default();
        for (is_done, expected) in [(true, Writes::Finished), (false, Writes::Failed)] {
            let writing = closing.writing("contrato.pdf");
            let ended = std::thread::scope(|scope| {
                scope.spawn(|| {
                    std::thread::sleep(Duration::from_millis(20));
                    if is_done {
                        writing.done();
                    } else {
                        drop(writing);
                    }
                });
                closing.wait_for_writes(Duration::from_secs(20))
            });
            assert_eq!(ended, expected);
            assert_eq!(closing.wait_for_writes(Duration::ZERO), Writes::None);
        }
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
