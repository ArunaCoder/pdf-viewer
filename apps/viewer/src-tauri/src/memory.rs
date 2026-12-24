//! O que o app lembra da leitura: os documentos recentes, como cada um foi deixado, as abas que
//! estavam abertas e, só enquanto ele não fecha, as que foram fechadas.
//!
//! Três preferências mandam nisto, e a régua é uma só: o que está desligado não se guarda, e
//! desligar apaga o que havia. Nada aqui segura a leitura: a falha de gravar vai para o log.

use std::collections::HashSet;
use std::io;
use std::path::{Path, PathBuf};

use serde_json::{Map, Value};

use crate::closed_tabs::{ClosedTab, LeftTab};
use crate::documents::{DocumentId, Entry, Source, display_name};
use crate::error::IpcError;
use crate::ipc::dto::{DocumentInfo, Reopened};
use crate::reading::ReadingView;
use crate::recent::{RecentId, RecentItem};
use crate::session::{StoredTabs, Tabs};
use crate::settings::{Settings, UpdateError};
use crate::state::AppState;

impl AppState {
    /// O documento como a página o recebe: com o ponto em que a leitura parou.
    pub(crate) fn with_view(&self, info: DocumentInfo) -> Result<DocumentInfo, IpcError> {
        if !self.current_settings()?.privacy.resumes_reading() {
            return Ok(info);
        }
        let view = match self.remembered_path(info.id)? {
            Some(path) => self.recent()?.view(&path),
            None => None,
        };
        Ok(DocumentInfo { view, ..info })
    }

    /// Põe o arquivo `path`, que acabou de abrir como o documento `id`, no topo dos recentes.
    pub(crate) fn record_recent(&self, id: DocumentId, path: &Path, name: &str) -> Result<(), IpcError> {
        self.forgotten()?.remove(&id);
        self.closed_tabs()?.opened(id, path);
        if self.current_settings()?.privacy.remember_documents && !self.opened_copies.contains(path) {
            log_failure("the recent files list", self.recent()?.record(path, name));
        }
        Ok(())
    }

    /// Os recentes que há para abrir: os que já têm aba ficam de fora.
    ///
    /// # Errors
    ///
    /// Trava envenenada.
    pub fn recent_to_open(&self) -> Result<Vec<RecentItem>, IpcError> {
        let mut open = Vec::new();
        for id in self.documents.ids()? {
            if let Some(Source::File(path)) = self.documents.source(id)? {
                open.push(path);
            }
        }
        Ok(self.recent()?.listed(&open).cloned().collect())
    }

    /// Tira o recente `id` da lista, e com ele tudo o que se lembrava do arquivo.
    ///
    /// # Errors
    ///
    /// A falha de gravar a lista.
    pub fn remove_recent(&self, id: RecentId) -> Result<(), IpcError> {
        let path = self.recent()?.get(id).map(|entry| entry.path.clone());
        if let Some(path) = path {
            self.closed_tabs()?.forget_file(&path);
        }
        self.recent()?
            .remove(id)
            .map_err(|error| IpcError::io("saving the recent files list", &error))
    }

    /// A página diz como o documento `id` está agora.
    ///
    /// # Errors
    ///
    /// Trava envenenada.
    pub fn remember_view(&self, id: DocumentId, view: ReadingView) -> Result<(), IpcError> {
        if !self.current_settings()?.privacy.resumes_reading() {
            return Ok(());
        }
        if let Some(path) = self.remembered_path(id)? {
            log_failure("the reading position", self.recent()?.set_view(&path, view));
        }
        Ok(())
    }

    /// Reabre as abas da última vez, se ela terminou bem e a pessoa quer isso. Os documentos
    /// ficam à espera: cada um só é lido do disco quando a aba dele é escolhida.
    ///
    /// # Errors
    ///
    /// Trava envenenada.
    pub fn begin_session(&self) -> Result<(), IpcError> {
        if !self.current_settings()?.privacy.restores_tabs() {
            return Ok(());
        }
        let last = self.session()?.begin();
        if let Some(last) = last {
            let tabs = self.postpone(last)?;
            self.session()?.set_current(tabs);
        }
        Ok(())
    }

    /// Reabre as abas de uma sessão que não terminou bem.
    ///
    /// # Errors
    ///
    /// Trava envenenada.
    pub fn reopen_offered(&self) -> Result<Reopened, IpcError> {
        let offered = self.session()?.take_offered();
        let tabs = self.postpone(offered.unwrap_or_default())?;
        Ok(Reopened {
            documents: self.document_infos(self.documents.deliver(&tabs.order)?)?,
            active: tabs.active,
        })
    }

    /// Esquece as abas de uma sessão que não terminou bem.
    ///
    /// # Errors
    ///
    /// Trava envenenada.
    pub fn refuse_offered(&self) -> Result<(), IpcError> {
        log_failure("the open tabs", self.session()?.refuse());
        Ok(())
    }

    fn postpone(&self, last: StoredTabs) -> Result<Tabs, IpcError> {
        let order = last
            .paths
            .into_iter()
            .map(|path| self.documents.postpone(path))
            .collect::<Result<Vec<_>, _>>()?;
        let active = last.active.and_then(|position| order.get(position)).copied();
        Ok(Tabs { order, active })
    }

    /// Os documentos `entries` como a página os recebe.
    pub(crate) fn document_infos(&self, entries: Vec<(DocumentId, Entry)>) -> Result<Vec<DocumentInfo>, IpcError> {
        entries
            .into_iter()
            .map(|entry| self.with_view(DocumentInfo::from(entry)))
            .collect()
    }

    /// A página arrumou as abas de outro jeito.
    ///
    /// # Errors
    ///
    /// Trava envenenada.
    pub fn set_tabs(&self, tabs: Tabs) -> Result<(), IpcError> {
        self.session()?.set_current(tabs);
        self.store_tabs()
    }

    fn store_tabs(&self) -> Result<(), IpcError> {
        if !self.current_settings()?.privacy.restores_tabs() {
            return Ok(());
        }
        let tabs = self.session()?.current().clone();
        let mut paths = Vec::new();
        let mut active = None;
        for id in tabs.order {
            let Some(path) = self.remembered_path(id)? else {
                continue;
            };
            if tabs.active == Some(id) {
                active = Some(paths.len());
            }
            paths.push(path);
        }
        log_failure("the open tabs", self.session()?.store(paths, active));
        Ok(())
    }

    /// Muda as preferências e, se for o caso, apaga o que elas deixaram de guardar.
    ///
    /// # Errors
    ///
    /// [`UpdateError`], já na forma da fronteira.
    pub fn update_settings(&self, changes: &Map<String, Value>) -> Result<(), IpcError> {
        let before = self.current_settings()?;
        let updated = self.settings()?.update(changes);
        let after = self.current_settings()?;
        if before.privacy != after.privacy {
            self.keep_only(&after)?;
        }
        match updated {
            Ok(()) => Ok(()),
            Err(UpdateError::NotSaved(error)) => Err(IpcError::io("saving the settings", &error)),
            Err(error @ UpdateError::Invalid(_)) => Err(IpcError::internal(error.to_string())),
        }
    }

    fn keep_only(&self, settings: &Settings) -> Result<(), IpcError> {
        let privacy = &settings.privacy;
        if !privacy.remember_documents {
            return self.forget_documents();
        }
        if !privacy.resume_reading {
            log_failure("the reading positions", self.recent()?.clear_views());
            self.closed_tabs()?.clear_views();
        }
        if privacy.restore_tabs {
            self.store_tabs()
        } else {
            log_failure("the open tabs", self.session()?.erase());
            Ok(())
        }
    }

    /// Apaga o histórico de leitura inteiro. O que está aberto continua aberto, e também some
    /// dele: só volta a ser lembrado o que se abrir daqui em diante.
    ///
    /// # Errors
    ///
    /// A falha de apagar os arquivos.
    pub fn forget_documents(&self) -> Result<(), IpcError> {
        let open: HashSet<DocumentId> = self.documents.ids()?.into_iter().collect();
        self.forgotten()?.extend(open);
        self.closed_tabs()?.clear();
        let recent = self.recent()?.clear();
        let session = self.session()?.erase();
        recent
            .and(session)
            .map_err(|error| IpcError::io("erasing the reading history", &error))
    }

    /// Fecha o documento `id` e libera os bytes dele. `seen` é quantas vezes a página já o
    /// recebeu (vide [`crate::documents::Documents::close`]), e `tab`, a aba que se foi, para
    /// ela poder voltar; `None` quando a aba ficou, com outro documento.
    ///
    /// # Errors
    ///
    /// Trava envenenada.
    pub fn close_document(&self, id: DocumentId, seen: u32, tab: Option<LeftTab>) -> Result<(), IpcError> {
        let closed = match tab {
            Some(tab) => self.closed_tab(id, tab)?,
            None => None,
        };
        self.closing.set_unsaved(id, false);
        self.document_closed(id)?;
        if self.documents.close(id, seen)? {
            log::info!("closed document {id}");
            if let Some(closed) = closed {
                self.closed_tabs()?.push(closed);
            }
        }
        Ok(())
    }

    /// O que se guarda da aba do documento `id`, se ele é um de que o app pode se lembrar.
    fn closed_tab(&self, id: DocumentId, tab: LeftTab) -> Result<Option<ClosedTab>, IpcError> {
        let privacy = self.current_settings()?.privacy;
        if !privacy.remember_documents || self.forgotten()?.contains(&id) {
            return Ok(None);
        }
        let Some(source) = self.documents.source(id)? else {
            return Ok(None);
        };
        let name = match &source {
            Source::File(path) if self.opened_copies.contains(path) => return Ok(None),
            Source::File(path) => display_name(path),
            Source::Attachment { .. } => self.documents.get(id)?.name.clone(),
        };
        Ok(Some(ClosedTab {
            id,
            name,
            source,
            place: tab.place,
            view: tab.view.filter(|_| privacy.resumes_reading()),
        }))
    }

    /// O documento `id` está fechando: a posição dele vai ao disco já.
    fn document_closed(&self, id: DocumentId) -> Result<(), IpcError> {
        self.session()?.loaded(id);
        self.forgotten()?.remove(&id);
        log_failure("the reading position", self.recent()?.flush());
        Ok(())
    }

    /// O app está fechando: grava o que esperava por isso.
    pub fn finish(&self) {
        if let Ok(mut recent) = self.recent() {
            log_failure("the reading positions", recent.flush());
        }
        if let Ok(mut session) = self.session() {
            log_failure("the open tabs", session.finish());
        }
        if let Ok(mut placement) = self.placement() {
            log_failure("the window placement", placement.save());
        }
    }

    /// O arquivo do documento `id`, se for um de que o app pode se lembrar.
    fn remembered_path(&self, id: DocumentId) -> Result<Option<PathBuf>, IpcError> {
        if self.forgotten()?.contains(&id) {
            return Ok(None);
        }
        Ok(match self.documents.source(id)? {
            // A cópia de um anexo aberta no programa padrão, quando ele é o próprio Violeta: o
            // arquivo é apagado ao fechar.
            Some(Source::File(path)) if !self.opened_copies.contains(&path) => Some(path),
            _ => None,
        })
    }

    pub(crate) fn current_settings(&self) -> Result<Settings, IpcError> {
        Ok(self.settings()?.current().clone())
    }
}

fn log_failure(what: &str, saved: io::Result<()>) {
    if let Err(error) = saved {
        log::warn!("could not save {what}: {error}");
    }
}

#[cfg(test)]
mod tests {
    use std::error::Error;
    use std::fs;
    use std::sync::mpsc::{Sender, channel};

    use serde_json::{Value, json};
    use tempfile::TempDir;

    use crate::documents::DocumentId;
    use crate::reading::tests::view_at;
    use crate::session::Tabs;
    use crate::state::{AppState, Notice};

    type TestResult = Result<(), Box<dyn Error>>;

    /// Um app instalado: o que ele guarda passa de uma partida para a outra.
    struct Installed {
        dir: TempDir,
        page: Sender<Notice>,
    }

    impl Installed {
        fn new() -> Result<Self, Box<dyn Error>> {
            Ok(Self {
                dir: tempfile::tempdir()?,
                page: channel().0,
            })
        }

        fn start(&self) -> Result<AppState, Box<dyn Error>> {
            let state = AppState::new(&self.dir.path().join("config"), self.dir.path().join("opened"));
            state.begin_session()?;
            Ok(state)
        }

        fn open(&self, state: &AppState, name: &str) -> Result<DocumentId, Box<dyn Error>> {
            let path = self.dir.path().join(name);
            fs::create_dir_all(path.parent().ok_or("a pasta")?)?;
            fs::write(&path, format!("%PDF-1.7 {name}"))?;
            Ok(state.open_path(&self.page, &path)?.id)
        }

        /// Tudo o que ficou escrito na pasta de configuração.
        fn written(&self) -> Result<String, Box<dyn Error>> {
            let config = self.dir.path().join("config");
            let mut text = String::new();
            for entry in fs::read_dir(config)? {
                text.push_str(&fs::read_to_string(entry?.path())?);
            }
            Ok(text)
        }
    }

    fn tabs(order: &[DocumentId], active: DocumentId) -> Tabs {
        Tabs {
            order: order.to_vec(),
            active: Some(active),
        }
    }

    fn names(state: &AppState) -> Result<Vec<String>, Box<dyn Error>> {
        let documents = state.start_session()?.documents;
        Ok(documents.into_iter().map(|info| info.name).collect())
    }

    fn privacy(name: &str, value: bool) -> Result<serde_json::Map<String, Value>, Box<dyn Error>> {
        Ok(serde_json::from_value(json!({ "privacy": { name: value } }))?)
    }

    #[test]
    fn the_tabs_and_the_reading_come_back_in_the_next_start() -> TestResult {
        let app = Installed::new()?;
        let first = app.start()?;
        let (a, b) = (app.open(&first, "a.pdf")?, app.open(&first, "b.pdf")?);
        first.set_tabs(tabs(&[b, a], a))?;
        first.remember_view(a, view_at(7)?)?;
        first.finish();

        let second = app.start()?;
        let session = second.start_session()?;
        let restored: Vec<(&str, Option<u32>, Option<u64>)> = session
            .documents
            .iter()
            .map(|info| (info.name.as_str(), info.view.as_ref().map(|view| view.page), info.size))
            .collect();
        assert_eq!(
            restored,
            [("b.pdf", None, None), ("a.pdf", Some(7), None)],
            "na ordem da tela, com a posição, e sem ler nenhum do disco"
        );
        assert_eq!(session.tabs.active, session.documents.get(1).map(|info| info.id));
        assert_eq!(session.interrupted, 0);
        Ok(())
    }

    #[test]
    fn the_file_asked_at_the_start_comes_to_the_front_of_the_restored_ones() -> TestResult {
        let app = Installed::new()?;
        let first = app.start()?;
        let (a, b) = (app.open(&first, "a.pdf")?, app.open(&first, "b.pdf")?);
        first.set_tabs(tabs(&[a, b], a))?;
        first.finish();

        let second = app.start()?;
        second.open_in_background(&app.page, vec![app.dir.path().join("b.pdf")]);
        // O leitor põe o documento à frente e só então o tira da lista dos que estão abrindo.
        while !second.start_session()?.opening.is_empty() {
            second.page_left();
            std::thread::sleep(std::time::Duration::from_millis(2));
        }
        let session = second.start_session()?;
        assert_eq!(session.documents.len(), 2, "a aba dele já estava lá");
        assert_eq!(session.tabs.active, session.documents.get(1).map(|info| info.id));
        Ok(())
    }

    #[test]
    fn a_session_that_fell_is_only_offered() -> TestResult {
        let app = Installed::new()?;
        let first = app.start()?;
        let a = app.open(&first, "a.pdf")?;
        first.set_tabs(tabs(&[a], a))?;
        drop(first);

        let second = app.start()?;
        let session = second.start_session()?;
        assert_eq!((session.documents.len(), session.interrupted), (0, 1));
        let reopened = second.reopen_offered()?;
        assert_eq!(reopened.active, reopened.documents.first().map(|info| info.id));
        assert_eq!(names(&second)?, ["a.pdf"]);
        assert_eq!(second.start_session()?.interrupted, 0);
        Ok(())
    }

    #[test]
    fn clearing_the_history_leaves_nothing_even_of_what_is_open() -> TestResult {
        let app = Installed::new()?;
        let state = app.start()?;
        let a = app.open(&state, "segredo.pdf")?;
        state.set_tabs(tabs(&[a], a))?;
        state.remember_view(a, view_at(2)?)?;
        state.forget_documents()?;

        state.remember_view(a, view_at(3)?)?;
        state.set_tabs(tabs(&[a], a))?;
        state.document_closed(a)?;
        state.finish();
        assert!(!app.written()?.contains("segredo"));

        // Aberto de novo, é um pedido de agora.
        app.open(&state, "segredo.pdf")?;
        assert!(app.written()?.contains("segredo"));
        Ok(())
    }

    #[test]
    fn what_is_turned_off_is_not_kept_and_what_was_kept_goes() -> TestResult {
        for (name, kept) in [
            ("rememberDocuments", (false, false, false)),
            ("resumeReading", (true, false, true)),
            ("restoreTabs", (true, true, false)),
        ] {
            let app = Installed::new()?;
            let state = app.start()?;
            let keep = |state: &AppState| -> TestResult {
                let a = app.open(state, "a.pdf")?;
                state.remember_view(a, view_at(2)?)?;
                state.set_tabs(tabs(&[a], a))?;
                state.finish();
                Ok(())
            };
            let config = app.dir.path().join("config");
            let found = || -> Result<(bool, bool, bool), Box<dyn Error>> {
                let recent = fs::read_to_string(config.join("recent.json")).unwrap_or_default();
                Ok((
                    recent.contains("a.pdf"),
                    recent.contains("page"),
                    config.join("session.json").exists(),
                ))
            };
            keep(&state)?;
            assert_eq!(found()?, (true, true, true), "ligado, guarda tudo");
            state.update_settings(&privacy(name, false)?)?;
            assert_eq!(found()?, kept, "desligar {name} apaga o que havia");
            keep(&state)?;
            assert_eq!(found()?, kept, "e, com {name} desligado, nada volta");
        }
        Ok(())
    }

    #[test]
    fn a_recent_that_has_a_tab_is_not_offered() -> TestResult {
        let app = Installed::new()?;
        let first = app.start()?;
        let (a, b) = (app.open(&first, "a.pdf")?, app.open(&first, "b.pdf")?);
        app.open(&first, "c.pdf")?;
        first.set_tabs(tabs(&[a], a))?;
        first.finish();

        // Na partida seguinte, a aba da última vez ainda nem foi lida do disco.
        let second = app.start()?;
        let offered = |state: &AppState| -> Result<Vec<String>, Box<dyn Error>> {
            Ok(state
                .recent_to_open()?
                .into_iter()
                .map(|item| item.entry.name)
                .collect())
        };
        assert_eq!(offered(&second)?, ["c.pdf", "b.pdf"]);
        assert_eq!(offered(&first)?, Vec::<String>::new(), "todos têm aba");
        first.close_document(b, 1, None)?;
        assert_eq!(offered(&first)?, ["b.pdf"]);
        Ok(())
    }

    #[test]
    fn the_copy_of_an_opened_attachment_is_not_remembered() -> TestResult {
        let app = Installed::new()?;
        let state = app.start()?;
        let copy = app.open(&state, "opened/1/anexo.pdf")?;
        state.set_tabs(tabs(&[copy], copy))?;
        state.finish();
        assert_eq!(state.recent()?.listed(&[]).count(), 0);
        assert_eq!(app.start()?.start_session()?.documents, Vec::new());
        Ok(())
    }
}
