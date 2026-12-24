//! O arquivo de um documento aberto que outro programa mudou: perceber, e abrir de novo.
//!
//! Nada aqui prende o arquivo nem o vigia. A página pergunta pelo documento que está à vista, e
//! a resposta sai do tamanho e da data dele, que se consultam sem abri-lo. O arquivo cuja
//! unidade saiu do ar não mudou: o documento continua inteiro na memória.

use std::fs::{self, File};
use std::path::Path;

use crate::documents::{DocumentId, OpenDocument, Source};
use crate::error::{IpcError, IpcErrorCode};
use crate::file_version::{FileVersion, stamp_of};
use crate::fs_ops::has_content;
use crate::ipc::dto::{DocumentInfo, FileOnDisk};
use crate::state::AppState;

impl AppState {
    /// Como está no disco o arquivo do documento `id`. `known` é a versão que a página já sabe
    /// que mudou: dela não se compara o conteúdo outra vez.
    ///
    /// # Errors
    ///
    /// Trava envenenada.
    pub fn file_on_disk(&self, id: DocumentId, known: Option<&str>) -> Result<FileOnDisk, IpcError> {
        let Some(document) = self.documents.if_open(id)? else {
            // A aba que ainda não foi lida abre o arquivo como ele estiver.
            return Ok(FileOnDisk::Same);
        };
        let (Source::File(path), Some(version)) = (&document.source, document.version()) else {
            return Ok(FileOnDisk::Same);
        };
        let Ok(metadata) = fs::metadata(path) else {
            return Ok(FileOnDisk::Away);
        };
        if version.is_current(&metadata) {
            return Ok(FileOnDisk::Same);
        }
        let stamp = stamp_of(&metadata);
        if known != Some(stamp.as_str())
            && let Some(renewed) = same_content(path, &document)
        {
            self.documents.recognize(id, version, renewed)?;
            return Ok(FileOnDisk::Same);
        }
        Ok(FileOnDisk::Changed { version: stamp })
    }

    /// Abre de novo o arquivo do documento `id`, como outro documento: o de agora continua
    /// aberto até a página ficar com o novo. `None` se o arquivo não mudou.
    ///
    /// # Errors
    ///
    /// [`IpcErrorCode::NotOnDisk`] no que veio de um anexo, e a falha de abrir o arquivo.
    pub fn reload(&self, id: DocumentId) -> Result<Option<DocumentInfo>, IpcError> {
        let Some(Source::File(path)) = self.documents.source(id)? else {
            return Err(IpcError::new(
                IpcErrorCode::NotOnDisk,
                "the document came from an attachment",
            ));
        };
        // O que está fora de alcance falha ao abrir, com o motivo.
        if self.file_on_disk(id, None)? == FileOnDisk::Same {
            return Ok(None);
        }
        let document = self.documents.open_file(self.documents.reserve(), &path)?;
        // O histórico apagado com o documento aberto não volta a falar dele.
        let forgotten = self.forgotten()?.contains(&id);
        if forgotten {
            self.forgotten()?.insert(document.id);
        }
        log::info!("reloaded document {id} as {}", document.id);
        Ok(Some(DocumentInfo::from(document.as_ref())))
    }
}

/// A versão do arquivo `path`, se ele guarda o mesmo que `document`: a sincronização e o
/// antivírus trocam a data do arquivo sem mudar nada nele. O que não se deixa ler mudou.
fn same_content(path: &Path, document: &OpenDocument) -> Option<FileVersion> {
    let file = File::open(path).ok()?;
    // A versão vem antes do conteúdo: o que mudar durante a leitura aparece na próxima consulta.
    let version = FileVersion::of(&file).ok()?;
    let same = version.size == document.size() && has_content(path, &document.bytes).ok()?;
    same.then_some(version)
}

#[cfg(test)]
mod tests {
    use std::assert_matches;
    use std::error::Error;
    use std::fs::{self, File};
    use std::path::PathBuf;
    use std::sync::mpsc::{Sender, channel};
    use std::time::{Duration, SystemTime};

    use crate::error::IpcErrorCode;
    use crate::ipc::dto::FileOnDisk;
    use crate::reading::tests::view_at;
    use crate::state::{AppState, Notice};

    type TestResult = Result<(), Box<dyn Error>>;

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

        fn path(&self) -> PathBuf {
            self.dir.path().join("relatorio.pdf")
        }

        /// Grava o arquivo, com uma data que é sempre outra.
        fn write(&self, content: &str, seconds: u64) -> TestResult {
            fs::write(self.path(), content)?;
            let modified = SystemTime::UNIX_EPOCH + Duration::from_secs(1_700_000_000 + seconds);
            Ok(File::options().write(true).open(self.path())?.set_modified(modified)?)
        }

        fn open(&self) -> Result<u64, Box<dyn Error>> {
            Ok(self.state.open_path(&self.page, &self.path())?.id)
        }
    }

    #[test]
    fn a_file_written_by_another_program_has_changed() -> TestResult {
        let bench = Bench::new()?;
        bench.write("%PDF-1.7 um", 0)?;
        let id = bench.open()?;
        assert_eq!(bench.state.file_on_disk(id, None)?, FileOnDisk::Same);

        bench.write("%PDF-1.7 dois", 1)?;
        let FileOnDisk::Changed { version } = bench.state.file_on_disk(id, None)? else {
            return Err("o arquivo mudou".into());
        };
        assert_eq!(
            bench.state.file_on_disk(id, Some(&version))?,
            FileOnDisk::Changed {
                version: version.clone()
            },
            "a mesma mudança tem sempre o mesmo nome"
        );
        bench.write("%PDF-1.7 três", 2)?;
        assert_matches!(
            bench.state.file_on_disk(id, Some(&version))?,
            FileOnDisk::Changed { version: newer } if newer != version
        );
        Ok(())
    }

    #[test]
    fn a_new_date_on_the_same_content_is_no_change() -> TestResult {
        let bench = Bench::new()?;
        bench.write("%PDF-1.7 um", 0)?;
        let id = bench.open()?;
        bench.write("%PDF-1.7 um", 9)?;
        assert_eq!(bench.state.file_on_disk(id, None)?, FileOnDisk::Same);
        assert_eq!(bench.state.reload(id)?, None);
        assert_eq!(bench.open()?, id, "e o arquivo pedido de novo leva à aba que já existe");
        Ok(())
    }

    #[test]
    fn a_change_that_keeps_the_size_is_seen() -> TestResult {
        let bench = Bench::new()?;
        bench.write("%PDF-1.7 um", 0)?;
        let id = bench.open()?;
        bench.write("%PDF-1.7 xy", 1)?;
        assert_matches!(bench.state.file_on_disk(id, None)?, FileOnDisk::Changed { .. });
        Ok(())
    }

    #[test]
    fn a_file_out_of_reach_has_not_changed() -> TestResult {
        let bench = Bench::new()?;
        bench.write("%PDF-1.7 um", 0)?;
        let id = bench.open()?;
        fs::remove_file(bench.path())?;
        assert_eq!(bench.state.file_on_disk(id, None)?, FileOnDisk::Away);
        assert_eq!(bench.state.documents.get(id)?.size(), 11, "a leitura continua");
        assert_matches!(bench.state.reload(id), Err(error) if error.code == IpcErrorCode::FileNotFound);

        bench.write("%PDF-1.7 um", 0)?;
        assert_eq!(
            bench.state.file_on_disk(id, None)?,
            FileOnDisk::Same,
            "a unidade voltou"
        );
        Ok(())
    }

    #[test]
    fn the_tab_that_was_not_read_yet_does_not_go_to_the_disk() -> TestResult {
        let bench = Bench::new()?;
        let id = bench.state.documents.postpone(bench.path())?;
        assert_eq!(bench.state.file_on_disk(id, None)?, FileOnDisk::Same);
        Ok(())
    }

    #[test]
    fn reloading_opens_another_document_and_keeps_the_old_one() -> TestResult {
        let bench = Bench::new()?;
        bench.write("%PDF-1.7 um", 0)?;
        let id = bench.open()?;
        assert_eq!(bench.state.reload(id)?, None);

        bench.write("%PDF-1.7 dois", 1)?;
        let newer = bench.state.reload(id)?.ok_or("o arquivo mudou")?;
        assert_ne!(newer.id, id);
        assert_eq!(newer.size, Some(13));
        assert_eq!(
            bench.state.documents.get(id)?.size(),
            11,
            "a página ainda mostra o antigo"
        );
        assert_eq!(bench.state.file_on_disk(newer.id, None)?, FileOnDisk::Same);

        bench.write("isto não é um PDF", 2)?;
        assert_matches!(bench.state.reload(newer.id), Err(error) if error.code == IpcErrorCode::NotAPdf);
        assert_eq!(bench.state.documents.get(newer.id)?.size(), 13);
        Ok(())
    }

    #[test]
    fn a_reloaded_document_stays_forgotten() -> TestResult {
        let bench = Bench::new()?;
        bench.write("%PDF-1.7 um", 0)?;
        let id = bench.open()?;
        bench.state.forget_documents()?;
        bench.write("%PDF-1.7 dois", 1)?;
        let newer = bench.state.reload(id)?.ok_or("o arquivo mudou")?.id;
        bench.state.close_document(id, 1, None)?;
        bench.state.remember_view(newer, view_at(2)?)?;
        bench.state.close_document(newer, 1, None)?;
        assert!(bench.state.recent_to_open()?.is_empty());
        assert_eq!(bench.state.recent()?.view(&bench.path()), None);
        Ok(())
    }
}
