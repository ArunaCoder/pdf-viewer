//! Os comandos da aba que volta: a que foi fechada, e a do arquivo que mudou no disco.

use tauri::{AppHandle, Runtime};

use super::attachments::open_as_document;
use super::dto::{DocumentInfo, FileOnDisk, OpenFailure, ReopenedTab};
use super::{blocking, state_of};
use crate::documents::{DocumentId, Source};
use crate::error::IpcError;
use crate::state::{AppState, Page};

/// Reabre a última aba fechada, no lugar e no ponto em que estava. A que não abre sai da vez,
/// e o próximo pedido vai à anterior.
#[tauri::command]
pub async fn reopen_closed_tab<R: Runtime>(app: AppHandle<R>) -> Result<ReopenedTab, IpcError> {
    blocking(move || reopen(&state_of(&app), &app)).await
}

/// Se outro programa mudou o arquivo do documento (vide [`AppState::file_on_disk`]).
#[tauri::command]
pub async fn file_on_disk<R: Runtime>(
    document_id: DocumentId,
    known: Option<String>,
    app: AppHandle<R>,
) -> Result<FileOnDisk, IpcError> {
    blocking(move || state_of(&app).file_on_disk(document_id, known.as_deref())).await
}

/// Abre o arquivo do documento como ele está agora; `None` se ele não mudou.
#[tauri::command]
pub async fn reload_document<R: Runtime>(
    document_id: DocumentId,
    app: AppHandle<R>,
) -> Result<Option<DocumentInfo>, IpcError> {
    blocking(move || state_of(&app).reload(document_id)).await
}

fn reopen(state: &AppState, page: &impl Page) -> Result<ReopenedTab, IpcError> {
    let open = state.documents.ids()?.into_iter().collect();
    let Some(tab) = state.closed_tabs()?.take_last(&open) else {
        return Ok(ReopenedTab::Nothing);
    };
    let opened = match &tab.source {
        Source::File(path) => state.open_path(page, path),
        Source::Attachment { parent, attachment } => open_as_document(state, *parent, *attachment),
    };
    match opened {
        Ok(info) => {
            state.closed_tabs()?.reopened(tab.id, info.id);
            let view = tab.view.or_else(|| info.view.clone());
            Ok(ReopenedTab::Opened {
                document: DocumentInfo { view, ..info },
                place: tab.place,
            })
        }
        Err(error) => {
            log::warn!("could not reopen document {}: {error}", tab.id);
            Ok(ReopenedTab::Failed(OpenFailure { name: tab.name, error }))
        }
    }
}

#[cfg(test)]
mod tests {
    use std::error::Error;
    use std::fs;
    use std::path::PathBuf;
    use std::sync::mpsc::{Sender, channel};

    use pdf_attachments::AttachmentId;
    use serde_json::json;

    use super::reopen;
    use crate::closed_tabs::LeftTab;
    use crate::error::IpcErrorCode;
    use crate::ipc::attachments::open_as_document;
    use crate::ipc::attachments::test_pdf::pdf_with;
    use crate::ipc::dto::{DocumentInfo, ReopenedTab};
    use crate::reading::ReadingView;
    use crate::reading::tests::view_at;
    use crate::state::{AppState, Notice};

    type TestResult = Result<(), Box<dyn Error>>;

    /// O nome, o lugar e a página de uma aba que voltou.
    type Returned = (String, usize, Option<u32>);

    struct Bench {
        dir: tempfile::TempDir,
        state: AppState,
        page: Sender<Notice>,
    }

    impl Bench {
        fn new() -> Result<Self, Box<dyn Error>> {
            let dir = tempfile::tempdir()?;
            let state = AppState::new(&dir.path().join("config"), dir.path().join("opened"));
            Ok(Self {
                dir,
                state,
                page: channel().0,
            })
        }

        fn path(&self, name: &str) -> PathBuf {
            self.dir.path().join(name)
        }

        fn open(&self, name: &str) -> Result<DocumentInfo, Box<dyn Error>> {
            let path = self.path(name);
            if !path.exists() {
                fs::write(&path, format!("%PDF-1.7 {name}"))?;
            }
            Ok(self.state.open_path(&self.page, &path)?)
        }

        fn close(&self, info: &DocumentInfo, place: usize, view: Option<ReadingView>) -> TestResult {
            Ok(self.state.close_document(info.id, 1, Some(LeftTab { place, view }))?)
        }

        fn set_privacy(&self, name: &str, value: bool) -> TestResult {
            let changes = serde_json::from_value(json!({ "privacy": { name: value } }))?;
            Ok(self.state.update_settings(&changes)?)
        }

        /// A aba que voltou; `None` se não havia o que reabrir.
        fn reopen(&self) -> Result<Option<Returned>, Box<dyn Error>> {
            Ok(match reopen(&self.state, &self.page)? {
                ReopenedTab::Opened { document, place } => {
                    Some((document.name, place, document.view.map(|view| view.page)))
                }
                ReopenedTab::Failed(failure) => return Err(failure.error.into()),
                ReopenedTab::Nothing => None,
            })
        }
    }

    #[test]
    fn a_closed_tab_comes_back_to_its_place_and_page() -> TestResult {
        let bench = Bench::new()?;
        let (a, b) = (bench.open("a.pdf")?, bench.open("b.pdf")?);
        bench.close(&b, 1, Some(view_at(7)?))?;
        bench.close(&a, 0, None)?;
        assert_eq!(bench.reopen()?, Some(("a.pdf".to_owned(), 0, None)));
        assert_eq!(bench.reopen()?, Some(("b.pdf".to_owned(), 1, Some(7))));
        assert_eq!(bench.reopen()?, None);
        Ok(())
    }

    #[test]
    fn the_file_that_left_says_so_and_does_not_block_the_one_before() -> TestResult {
        let bench = Bench::new()?;
        let (a, b) = (bench.open("a.pdf")?, bench.open("b.pdf")?);
        bench.close(&a, 0, None)?;
        bench.close(&b, 0, None)?;
        fs::remove_file(bench.path("b.pdf"))?;
        let ReopenedTab::Failed(failure) = reopen(&bench.state, &bench.page)? else {
            return Err("o arquivo que sumiu não abre".into());
        };
        assert_eq!(
            (failure.name.as_str(), failure.error.code),
            ("b.pdf", IpcErrorCode::FileNotFound)
        );
        assert_eq!(bench.reopen()?.map(|(name, ..)| name).as_deref(), Some("a.pdf"));
        Ok(())
    }

    #[test]
    fn what_was_opened_again_or_only_swapped_is_not_reopened() -> TestResult {
        let bench = Bench::new()?;
        let first = bench.open("a.pdf")?;
        bench.close(&first, 0, None)?;
        let again = bench.open("a.pdf")?;
        assert_eq!(bench.reopen()?, None, "ele já está aberto");
        bench.state.close_document(again.id, 1, None)?;
        assert_eq!(bench.reopen()?, None, "a aba ficou com outro documento");
        Ok(())
    }

    #[test]
    fn clearing_the_history_leaves_no_tab_to_reopen() -> TestResult {
        let bench = Bench::new()?;
        let (closed, open) = (bench.open("a.pdf")?, bench.open("b.pdf")?);
        bench.close(&closed, 0, None)?;
        bench.state.forget_documents()?;
        assert_eq!(bench.reopen()?, None);
        bench.close(&open, 0, None)?;
        assert_eq!(bench.reopen()?, None, "nem o que estava aberto na hora");

        let later = bench.open("a.pdf")?;
        bench.close(&later, 0, None)?;
        assert!(bench.reopen()?.is_some(), "o que se abre depois é um pedido novo");
        Ok(())
    }

    #[test]
    fn what_is_turned_off_is_not_kept_for_the_closed_tabs_either() -> TestResult {
        let bench = Bench::new()?;
        let a = bench.open("a.pdf")?;
        bench.close(&a, 0, Some(view_at(7)?))?;
        bench.set_privacy("resumeReading", false)?;
        assert_eq!(bench.reopen()?, Some(("a.pdf".to_owned(), 0, None)));

        let b = bench.open("b.pdf")?;
        bench.close(&b, 0, None)?;
        bench.set_privacy("rememberDocuments", false)?;
        assert_eq!(bench.reopen()?, None);
        let c = bench.open("c.pdf")?;
        bench.close(&c, 0, None)?;
        assert_eq!(bench.reopen()?, None);
        Ok(())
    }

    #[test]
    fn removing_a_recent_forgets_its_closed_tab() -> TestResult {
        let bench = Bench::new()?;
        let a = bench.open("a.pdf")?;
        bench.close(&a, 0, None)?;
        let recent = bench.state.recent()?.listed(&[]).next().map(|item| item.id);
        bench.state.forget_recent(recent.ok_or("o recente")?)?;
        assert_eq!(bench.reopen()?, None);
        Ok(())
    }

    #[test]
    fn an_attachment_tab_comes_back_from_the_document_that_came_back() -> TestResult {
        let bench = Bench::new()?;
        fs::write(bench.path("pasta.pdf"), pdf_with(&[("nota.pdf", b"%PDF-1.7 nota")])?)?;
        let parent = bench.open("pasta.pdf")?;
        let note = open_as_document(&bench.state, parent.id, AttachmentId::new(0))?;
        bench.close(&note, 1, Some(view_at(3)?))?;
        assert_eq!(bench.reopen()?, Some(("nota.pdf".to_owned(), 1, Some(3))));

        let note = open_as_document(&bench.state, parent.id, AttachmentId::new(0))?;
        bench.close(&parent, 0, None)?;
        bench
            .state
            .close_document(note.id, 2, Some(LeftTab { place: 0, view: None }))?;
        assert_eq!(
            bench.reopen()?.map(|(name, ..)| name).as_deref(),
            Some("pasta.pdf"),
            "o documento volta antes do anexo dele"
        );
        assert_eq!(bench.reopen()?, Some(("nota.pdf".to_owned(), 0, None)));
        Ok(())
    }

    #[test]
    fn the_copy_of_an_opened_attachment_does_not_come_back() -> TestResult {
        let bench = Bench::new()?;
        fs::create_dir_all(bench.path("opened/1"))?;
        let copy = bench.open("opened/1/anexo.pdf")?;
        bench.close(&copy, 0, None)?;
        assert_eq!(bench.reopen()?, None);
        Ok(())
    }
}
