//! O estado do app que os comandos compartilham, e a chegada de documentos.
//!
//! Um documento pode ser pedido antes de haver quem o receba: a linha de comando e a segunda
//! instância chegam enquanto a janela ainda nasce, e uma recarga troca a página com arquivos
//! ainda abrindo. A regra é uma só. O que **abriu** fica no registro de documentos; o que
//! **falhou** e o que **está abrindo** ficam na [`Inbox`]. A página que sobe recebe os três
//! de uma vez ([`AppState::start_session`]) e, dali em diante, um aviso por mudança.

use std::collections::{BTreeMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use tauri::{AppHandle, Emitter as _, Runtime};

use crate::assembly::ChosenFiles;
use crate::attachment_report::StoppedReports;
use crate::bookmarks::BookmarkFile;
use crate::closed_tabs::ClosedTabs;
use crate::closing::Closing;
use crate::documents::{DocumentId, Documents, display_name};
use crate::error::IpcError;
use crate::ipc::dto::{DocumentInfo, OpenFailure, OpenOutcome, Session};
use crate::opened_copies::OpenedCopies;
use crate::placement::Placement;
use crate::recent::RecentFiles;
use crate::saved_places::SavedPlaces;
use crate::session::SessionTabs;
use crate::settings::SettingsFile;
use crate::updates::Updates;

/// O evento que entrega ao webview documentos abertos por fora dele.
const DOCUMENTS_OPENED_EVENT: &str = "documents-opened";

/// O evento com os nomes dos arquivos que estão abrindo agora.
const DOCUMENTS_OPENING_EVENT: &str = "documents-opening";

/// Quantos arquivos se leem ao mesmo tempo. Mais de um para que o caminho morto — o servidor
/// que leva meio minuto para não responder — não segure os outros do mesmo pedido.
const MAX_READERS: usize = 4;

/// Um aviso à página.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Notice {
    /// Um documento abriu, ou falhou.
    Opened(OpenOutcome),
    /// Os arquivos que estão abrindo mudaram; vão todos, na ordem do pedido.
    Opening(Vec<String>),
}

/// Quem leva os avisos à página: o `AppHandle` no app, uma lista nos testes.
pub trait Page: Clone + Send + 'static {
    /// Entrega `notice` à página.
    fn notify(&self, notice: Notice);
}

impl<R: Runtime> Page for AppHandle<R> {
    fn notify(&self, notice: Notice) {
        let sent = match notice {
            Notice::Opened(outcome) => self.emit(DOCUMENTS_OPENED_EVENT, outcome),
            Notice::Opening(names) => self.emit(DOCUMENTS_OPENING_EVENT, names),
        };
        if let Err(error) = sent {
            log::error!("could not notify the webview: {error}");
        }
    }
}

/// O estado compartilhado. Clonar é barato: são todos `Arc`.
#[derive(Clone)]
pub struct AppState {
    pub documents: Arc<Documents>,
    pub opened_copies: Arc<OpenedCopies>,
    /// Os arquivos escolhidos para juntar e os que nasceram daqui.
    pub chosen_files: Arc<ChosenFiles>,
    /// Onde se gravou por último, para mostrar na pasta.
    pub saved_places: Arc<SavedPlaces>,
    /// As relações de anexos que a pessoa mandou parar.
    pub stopped_reports: Arc<StoppedReports>,
    /// O que está por salvar, que segura o fechamento da janela.
    pub closing: Closing,
    recent: Arc<Mutex<RecentFiles>>,
    bookmarks: Arc<Mutex<BookmarkFile>>,
    settings: Arc<Mutex<SettingsFile>>,
    placement: Arc<Mutex<Placement>>,
    /// Presa enquanto se pergunta sobre um link.
    pub link_question: Arc<Mutex<()>>,
    session: Arc<Mutex<SessionTabs>>,
    /// Os documentos abertos de que a pessoa mandou esquecer.
    forgotten: Arc<Mutex<HashSet<DocumentId>>>,
    closed_tabs: Arc<Mutex<ClosedTabs>>,
    inbox: Arc<Mutex<Inbox>>,
    /// Quem monta o app diz se ele se atualiza; até lá, não.
    pub updates: Arc<Updates>,
}

impl AppState {
    /// O estado de um app que acabou de subir, com os arquivos dele em `config_dir` e as cópias
    /// de anexo em `opened_dir`. Não toca no disco.
    pub fn new(config_dir: &Path, opened_dir: PathBuf) -> Self {
        Self {
            documents: Arc::default(),
            opened_copies: Arc::new(OpenedCopies::new(opened_dir)),
            chosen_files: Arc::default(),
            saved_places: Arc::default(),
            stopped_reports: Arc::default(),
            recent: Arc::new(Mutex::new(RecentFiles::new(config_dir.join("recent.json")))),
            bookmarks: Arc::new(Mutex::new(BookmarkFile::new(config_dir.join("bookmarks.json")))),
            settings: Arc::new(Mutex::new(SettingsFile::new(config_dir.join("settings.json")))),
            placement: Arc::new(Mutex::new(Placement::new(config_dir.join("window.json")))),
            session: Arc::new(Mutex::new(SessionTabs::new(config_dir.join("session.json")))),
            link_question: Arc::default(),
            forgotten: Arc::default(),
            closed_tabs: Arc::default(),
            inbox: Arc::default(),
            closing: Closing::default(),
            updates: Arc::new(Updates::new(config_dir, false)),
        }
    }

    pub fn recent(&self) -> Result<MutexGuard<'_, RecentFiles>, IpcError> {
        lock(&self.recent)
    }

    pub(crate) fn bookmarks(&self) -> Result<MutexGuard<'_, BookmarkFile>, IpcError> {
        lock(&self.bookmarks)
    }

    pub fn settings(&self) -> Result<MutexGuard<'_, SettingsFile>, IpcError> {
        lock(&self.settings)
    }

    pub fn placement(&self) -> Result<MutexGuard<'_, Placement>, IpcError> {
        lock(&self.placement)
    }

    pub fn session(&self) -> Result<MutexGuard<'_, SessionTabs>, IpcError> {
        lock(&self.session)
    }

    pub(crate) fn forgotten(&self) -> Result<MutexGuard<'_, HashSet<DocumentId>>, IpcError> {
        lock(&self.forgotten)
    }

    pub(crate) fn closed_tabs(&self) -> Result<MutexGuard<'_, ClosedTabs>, IpcError> {
        lock(&self.closed_tabs)
    }

    /// Abre o PDF em `path` e o põe no topo dos recentes; enquanto lê, a página mostra que
    /// ele está abrindo.
    ///
    /// # Errors
    ///
    /// A falha de abrir; a de gravar os recentes só vai para o log, porque o documento
    /// abriu.
    pub fn open_path(&self, page: &impl Page, path: &Path) -> Result<DocumentInfo, IpcError> {
        let id = self.documents.reserve();
        self.inbox().begin(page, [(id, display_name(path))]);
        let opened = self.read(id, path);
        self.inbox().end(page, id);
        opened
    }

    /// Abre `paths` fora da thread de quem chama — ler um PDF grande levaria segundos — e
    /// entrega cada um à página assim que termina. O último pedido é o que ela mostra.
    pub fn open_in_background<P: Page>(&self, page: &P, paths: Vec<PathBuf>) {
        let last = paths.len().saturating_sub(1);
        let requests: VecDeque<Request> = paths
            .into_iter()
            .enumerate()
            .map(|(position, path)| Request {
                id: self.documents.reserve(),
                path,
                background: position < last,
            })
            .collect();
        if requests.is_empty() {
            return;
        }
        self.inbox().begin(
            page,
            requests.iter().map(|request| (request.id, display_name(&request.path))),
        );
        let readers = requests.len().min(MAX_READERS);
        let queue = Arc::new(Mutex::new(requests));
        for _ in 0..readers {
            let (state, page, thread_queue) = (self.clone(), page.clone(), Arc::clone(&queue));
            let spawned = std::thread::Builder::new()
                .name("open-documents".to_owned())
                .spawn(move || {
                    while let Some(request) = next(&thread_queue) {
                        state.serve(&page, &request);
                    }
                });
            if let Err(error) = spawned {
                log::error!("could not start a thread to open documents: {error}");
            }
        }
    }

    fn serve(&self, page: &impl Page, request: &Request) {
        let mut outcome = OpenOutcome {
            background: request.background,
            ..OpenOutcome::default()
        };
        match self.read(request.id, &request.path) {
            Ok(info) => outcome.opened.push(info),
            Err(error) => {
                log::warn!("could not open document {}: {error}", request.id);
                let name = display_name(&request.path);
                outcome.failed.push(OpenFailure { name, error });
            }
        }
        let mut inbox = self.inbox();
        if let (false, false, [info]) = (inbox.listening, request.background, outcome.opened.as_slice()) {
            // Sem página para mostrá-lo agora, quem o põe à frente é a próxima.
            if let Ok(mut session) = self.session() {
                session.activate(info.id);
            }
        }
        inbox.deliver(page, outcome);
        inbox.end(page, request.id);
    }

    fn read(&self, id: DocumentId, path: &Path) -> Result<DocumentInfo, IpcError> {
        let document = self.documents.open_file(id, path)?;
        self.record_recent(document.id, path, &document.name)?;
        log::info!("opened document {} ({} bytes)", document.id, document.size());
        self.with_view(DocumentInfo::from(document.as_ref()))
    }

    /// O que a página que acabou de subir precisa mostrar: os documentos abertos — os da
    /// linha de comando, na partida; as abas de antes, numa recarga —, o que falhou sem
    /// ninguém para ver e o que ainda está abrindo. A partir daqui, as mudanças vão como
    /// aviso.
    ///
    /// O que estava por salvar numa página anterior se foi com ela.
    ///
    /// # Errors
    ///
    /// Trava envenenada.
    pub fn start_session(&self) -> Result<Session, IpcError> {
        self.closing.page_arrived();
        let settings = self.current_settings()?;
        // Os documentos e as abas são lidos com a caixa na mão: o que abrir depois já sai como
        // aviso, e nenhum documento escapa entre as duas formas.
        let mut inbox = self.inbox();
        let documents = self.document_infos(self.documents.deliver_all()?)?;
        let (tabs, interrupted) = {
            let mut session = self.session()?;
            session.page_arrived();
            (session.current().clone(), session.offered())
        };
        let (failed, opening) = inbox.page_arrived();
        drop(inbox);
        Ok(Session {
            documents,
            failed,
            opening,
            settings,
            tabs,
            interrupted,
            updates: self.updates.is_available(),
        })
    }

    /// A página está sendo trocada; até a próxima subir, o que falhar espera por ela.
    pub fn page_left(&self) {
        self.inbox().page_left();
    }

    /// A caixa não tem estado que um panic deixe pela metade, e a chegada de documentos não
    /// para por causa de um.
    fn inbox(&self) -> MutexGuard<'_, Inbox> {
        self.inbox.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

fn lock<T>(shared: &Mutex<T>) -> Result<MutexGuard<'_, T>, IpcError> {
    shared
        .lock()
        .map_err(|_| IpcError::internal("a lock of the app state is poisoned"))
}

/// Um arquivo pedido.
struct Request {
    id: DocumentId,
    path: PathBuf,
    /// Se outro arquivo do mesmo pedido é o que a página deve mostrar.
    background: bool,
}

fn next(queue: &Mutex<VecDeque<Request>>) -> Option<Request> {
    queue.lock().unwrap_or_else(PoisonError::into_inner).pop_front()
}

/// O que a página ainda não sabe, guardado enquanto não há página para saber.
#[derive(Default)]
struct Inbox {
    /// Se há uma página ouvindo.
    listening: bool,
    failed: Vec<OpenFailure>,
    opening: BTreeMap<DocumentId, String>,
}

impl Inbox {
    fn begin(&mut self, page: &impl Page, files: impl IntoIterator<Item = (DocumentId, String)>) {
        self.opening.extend(files);
        self.notify_opening(page);
    }

    fn end(&mut self, page: &impl Page, id: DocumentId) {
        self.opening.remove(&id);
        self.notify_opening(page);
    }

    fn notify_opening(&self, page: &impl Page) {
        if self.listening {
            page.notify(Notice::Opening(self.opening.values().cloned().collect()));
        }
    }

    fn deliver(&mut self, page: &impl Page, outcome: OpenOutcome) {
        if self.listening {
            page.notify(Notice::Opened(outcome));
        } else {
            // O que abriu a próxima página acha no registro de documentos.
            self.failed.extend(outcome.failed);
        }
    }

    fn page_arrived(&mut self) -> (Vec<OpenFailure>, Vec<String>) {
        self.listening = true;
        (
            std::mem::take(&mut self.failed),
            self.opening.values().cloned().collect(),
        )
    }

    const fn page_left(&mut self) {
        self.listening = false;
    }
}

#[cfg(test)]
mod tests {
    use std::error::Error;
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::sync::mpsc::{Receiver, Sender, channel};
    use std::time::Duration;

    use super::{AppState, Notice, Page};
    use crate::error::IpcErrorCode;

    type TestResult = Result<(), Box<dyn Error>>;

    impl Page for Sender<Notice> {
        fn notify(&self, notice: Notice) {
            // O teste que já terminou não ouve mais; não há a quem reclamar.
            let _ = self.send(notice);
        }
    }

    impl AppState {
        /// Espera as leituras em curso terminarem, sem se passar por uma página: a que estiver
        /// ouvindo quando o documento abre é avisada, e a próxima não o põe mais à frente.
        pub fn wait_for_readers(&self) {
            while !self.inbox().opening.is_empty() {
                std::thread::sleep(Duration::from_millis(2));
            }
        }
    }

    struct Bench {
        dir: tempfile::TempDir,
        state: AppState,
        page: Sender<Notice>,
        notices: Receiver<Notice>,
    }

    impl Bench {
        fn new() -> Result<Self, Box<dyn Error>> {
            let dir = tempfile::tempdir()?;
            let state = AppState::new(dir.path(), dir.path().join("opened"));
            let (page, notices) = channel();
            Ok(Self {
                dir,
                state,
                page,
                notices,
            })
        }

        fn pdf(&self, name: &str) -> Result<PathBuf, Box<dyn Error>> {
            let path = self.dir.path().join(name);
            fs::write(&path, format!("%PDF-1.7 {name}"))?;
            Ok(path)
        }

        /// Os avisos até nada mais estar abrindo.
        fn until_idle(&self) -> Result<Vec<Notice>, Box<dyn Error>> {
            let mut seen = Vec::new();
            loop {
                let notice = self.notices.recv_timeout(Duration::from_secs(20))?;
                let idle = notice == Notice::Opening(Vec::new());
                seen.push(notice);
                if idle {
                    return Ok(seen);
                }
            }
        }

        fn session_names(&self) -> Result<Vec<String>, Box<dyn Error>> {
            let session = self.state.start_session()?;
            Ok(session.documents.into_iter().map(|info| info.name).collect())
        }
    }

    /// Os nomes que chegaram à página, e se vieram para o primeiro plano.
    fn arrivals(notices: &[Notice]) -> Vec<(String, bool)> {
        notices
            .iter()
            .filter_map(|notice| match notice {
                Notice::Opened(outcome) => Some(outcome),
                Notice::Opening(_) => None,
            })
            .flat_map(|outcome| {
                outcome
                    .opened
                    .iter()
                    .map(|info| (info.name.clone(), !outcome.background))
            })
            .collect()
    }

    #[test]
    fn files_that_arrive_before_the_page_all_open_in_the_order_asked() -> TestResult {
        let bench = Bench::new()?;
        // A seleção de cinco PDFs no Explorador: um processo por arquivo, e quatro deles
        // entregam o seu à primeira instância antes de a página dela existir.
        let names = ["a.pdf", "b.pdf", "c.pdf", "d.pdf", "e.pdf"];
        for name in names {
            let path = bench.pdf(name)?;
            bench.state.open_in_background(&bench.page, vec![path]);
        }
        bench.state.wait_for_readers();
        assert_eq!(bench.session_names()?, names);
        assert!(bench.notices.try_recv().is_err(), "sem página, nenhum aviso sai");
        Ok(())
    }

    #[test]
    fn a_page_that_reloads_finds_every_document_once() -> TestResult {
        let bench = Bench::new()?;
        bench.state.start_session()?;
        let paths = vec![bench.pdf("a.pdf")?, bench.pdf("b.pdf")?];
        bench.state.open_in_background(&bench.page, paths);
        bench.until_idle()?;

        bench.state.page_left();
        // Um arquivo que abre, e um que falha, enquanto a página troca.
        let paths = vec![bench.pdf("c.pdf")?, bench.dir.path().join("sumiu.pdf")];
        bench.state.open_in_background(&bench.page, paths);
        bench.state.wait_for_readers();

        let session = bench.state.start_session()?;
        let names: Vec<&str> = session.documents.iter().map(|info| info.name.as_str()).collect();
        assert_eq!(names, ["a.pdf", "b.pdf", "c.pdf"]);
        let failed: Vec<&str> = session.failed.iter().map(|failure| failure.name.as_str()).collect();
        assert_eq!(failed, ["sumiu.pdf"]);

        let again = bench.state.start_session()?;
        assert_eq!(again.documents, session.documents, "recarregar não reabre nem duplica");
        assert!(again.failed.is_empty(), "a falha já foi mostrada");
        Ok(())
    }

    #[test]
    fn each_file_is_delivered_alone_and_the_last_one_asked_comes_to_the_front() -> TestResult {
        let bench = Bench::new()?;
        bench.state.start_session()?;
        let paths = vec![
            bench.pdf("a.pdf")?,
            bench.dir.path().join("sumiu.pdf"),
            bench.pdf("b.pdf")?,
        ];
        bench.state.open_in_background(&bench.page, paths);
        let notices = bench.until_idle()?;

        assert_eq!(
            notices.first(),
            Some(&Notice::Opening(vec![
                "a.pdf".to_owned(),
                "sumiu.pdf".to_owned(),
                "b.pdf".to_owned()
            ]))
        );
        let mut arrived = arrivals(&notices);
        arrived.sort();
        assert_eq!(arrived, [("a.pdf".to_owned(), false), ("b.pdf".to_owned(), true)]);
        let failures: Vec<_> = notices
            .iter()
            .filter_map(|notice| match notice {
                Notice::Opened(outcome) => outcome.failed.first(),
                Notice::Opening(_) => None,
            })
            .map(|failure| (failure.name.as_str(), failure.error.code))
            .collect();
        assert_eq!(failures, [("sumiu.pdf", IpcErrorCode::FileNotFound)]);
        Ok(())
    }

    #[test]
    fn a_file_that_is_still_opening_is_named_to_the_page_that_arrives() -> TestResult {
        let bench = Bench::new()?;
        let id = bench.state.documents.reserve();
        bench.state.inbox().begin(&bench.page, [(id, "lento.pdf".to_owned())]);
        assert_eq!(bench.state.start_session()?.opening, ["lento.pdf"]);

        bench.state.inbox().end(&bench.page, id);
        assert_eq!(bench.until_idle()?, [Notice::Opening(Vec::new())]);
        Ok(())
    }

    #[test]
    fn the_file_already_open_comes_back_as_the_same_document() -> TestResult {
        let bench = Bench::new()?;
        bench.state.start_session()?;
        let path = bench.pdf("a.pdf")?;
        let first = bench.state.open_path(&bench.page, &path)?;
        let again = bench.state.open_path(&bench.page, &path)?;
        assert_eq!(again, first);

        bench.state.open_in_background(&bench.page, vec![path]);
        bench.state.wait_for_readers();
        assert_eq!(bench.session_names()?, ["a.pdf"]);
        Ok(())
    }

    #[test]
    fn a_recent_is_recorded_only_for_what_opened() -> TestResult {
        let bench = Bench::new()?;
        let path = bench.pdf("a.pdf")?;
        bench.state.open_path(&bench.page, &path)?;
        let missing = bench.state.open_path(&bench.page, Path::new("sumiu.pdf"));
        assert!(missing.is_err());
        let recorded: Vec<PathBuf> = bench
            .state
            .recent()?
            .listed(&[])
            .map(|item| item.entry.path.clone())
            .collect();
        assert_eq!(recorded, [path]);
        Ok(())
    }
}
