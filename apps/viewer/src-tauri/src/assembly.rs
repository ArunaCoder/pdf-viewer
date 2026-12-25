//! O arquivo novo que nasce de outros: as páginas extraídas de um PDF, vários PDFs reunidos.
//!
//! Quem monta os bytes é o pdf.js, no webview. Aqui fica o que toca o disco: os arquivos que
//! a pessoa escolheu para juntar, que o webview conhece só por um [`FileId`], e a gravação do
//! arquivo novo, com duas garantias que não dependem de o webview se comportar bem:
//!
//! - ele **nunca substitui um PDF de onde saiu**, nem outro que está aberto: extrair três
//!   páginas por cima do original perderia as outras;
//! - ele leva a **marca de baixado** se algum dos que lhe deram página a tinha, ou veio de um
//!   anexo.
//!
//! O arquivo de texto que sai de um documento é gravado com as mesmas ([`crate::text_export`]).

use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use pdf_attachments::file_name::{SafeFileName, safe_file_name};
use pdf_attachments::kind::looks_like_pdf;

use crate::documents::{DocumentId, Documents, MAX_DOCUMENT_BYTES, Source, display_name, read_file};
use crate::error::{IpcError, IpcErrorCode};
use crate::file_version::FileVersion;
use crate::fs_ops::{carry_internet_mark, mark_from_internet, replace_with};
use crate::saving::{check_size, is_same_file};

/// O maior trecho de páginas que entra no nome sugerido; acima disso ele não diz mais nada.
const MAX_PAGES_IN_NAME: usize = 40;

/// Um arquivo que a pessoa escolheu num seletor nativo, nesta sessão.
pub type FileId = u64;

/// Os arquivos que a pessoa escolheu, por id.
#[derive(Default)]
pub struct ChosenFiles {
    files: Mutex<BTreeMap<FileId, Chosen>>,
}

struct Chosen {
    path: PathBuf,
    /// Como o arquivo estava na primeira leitura.
    seen: Option<FileVersion>,
}

impl ChosenFiles {
    /// Guarda `path` e devolve o id dele.
    ///
    /// # Errors
    ///
    /// Trava envenenada.
    pub fn add(&self, path: PathBuf) -> Result<FileId, IpcError> {
        let mut files = self.lock()?;
        let id = files.last_key_value().map_or(0, |(id, _)| id.saturating_add(1));
        files.insert(id, Chosen { path, seen: None });
        drop(files);
        Ok(id)
    }

    /// O caminho do arquivo `id`.
    ///
    /// # Errors
    ///
    /// Id que não saiu de [`Self::add`].
    pub fn path(&self, id: FileId) -> Result<PathBuf, IpcError> {
        let files = self.lock()?;
        files
            .get(&id)
            .map(|file| file.path.clone())
            .ok_or_else(|| unknown_file(id))
    }

    /// Os bytes do arquivo `id`, os mesmos a cada leitura: as páginas que a pessoa viu na lista
    /// são as que vão para o arquivo reunido.
    ///
    /// # Errors
    ///
    /// As de [`read_file`] e de [`check_content`]; [`IpcErrorCode::FileChanged`] se outro
    /// programa mexeu no arquivo desde a primeira leitura.
    pub fn bytes(&self, id: FileId) -> Result<Vec<u8>, IpcError> {
        let path = self.path(id)?;
        let (bytes, version) = read_file(&path)?;
        check_content(&bytes)?;
        let first = self
            .lock()?
            .get_mut(&id)
            .map(|file| file.seen.get_or_insert_with(|| version.clone()).clone());
        if first == Some(version) {
            return Ok(bytes);
        }
        Err(IpcError::new(
            IpcErrorCode::FileChanged,
            "the file changed after it was chosen",
        ))
    }

    fn lock(&self) -> Result<MutexGuard<'_, BTreeMap<FileId, Chosen>>, IpcError> {
        self.files
            .lock()
            .map_err(|_| IpcError::internal("the chosen files lock is poisoned"))
    }
}

fn unknown_file(id: FileId) -> IpcError {
    IpcError::internal(format!("there is no chosen file {id}"))
}

/// De onde vieram páginas de um arquivo novo.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Origin {
    /// Um documento aberto numa aba.
    Document(DocumentId),
    /// Um arquivo escolhido no seletor.
    File(FileId),
}

/// Um arquivo novo por gravar, com o que se sabe de onde ele veio.
#[derive(Debug, PartialEq, Eq)]
pub struct NewFile {
    name: SafeFileName,
    sources: Vec<Source>,
}

impl NewFile {
    /// O arquivo novo de páginas tiradas de `origins`. `pages` é o trecho extraído, como
    /// `1-3, 7`, quando a origem é uma só.
    ///
    /// # Errors
    ///
    /// Nenhuma origem, ou uma que não existe.
    pub fn from_origins(
        documents: &Documents,
        files: &ChosenFiles,
        origins: &[Origin],
        pages: Option<&str>,
    ) -> Result<Self, IpcError> {
        let mut first = None;
        let mut sources = Vec::with_capacity(origins.len());
        for origin in origins {
            let (name, source) = match origin {
                Origin::Document(id) => {
                    let document = documents.get(*id)?;
                    (document.name.clone(), document.source.clone())
                }
                Origin::File(id) => {
                    let path = files.path(*id)?;
                    (display_name(&path), Source::File(path))
                }
            };
            first.get_or_insert(name);
            sources.push(source);
        }
        let first = first.ok_or_else(|| IpcError::internal("the new file has no origin"))?;
        Ok(Self {
            name: suggested_name(&first, sources.len(), pages),
            sources,
        })
    }

    /// O nome sugerido.
    pub const fn name(&self) -> &SafeFileName {
        &self.name
    }

    /// Grava `bytes` em `path`, o lugar que a pessoa escolheu.
    ///
    /// # Errors
    ///
    /// As de [`check_content`] e as de [`write_from`].
    pub fn write(&self, documents: &Documents, path: &Path, bytes: &[u8]) -> Result<(), IpcError> {
        check_content(bytes)?;
        write_from(&self.sources, documents, path, bytes)
    }
}

/// Grava em `path`, o lugar que a pessoa escolheu, o que saiu de `sources`, com as duas
/// garantias do `//!` do módulo.
///
/// # Errors
///
/// [`IpcErrorCode::OverwritesSource`] se `path` é um dos arquivos de origem ou de um documento
/// aberto; e a falha do disco.
pub fn write_from(sources: &[Source], documents: &Documents, path: &Path, bytes: &[u8]) -> Result<(), IpcError> {
    let is_source = sources
        .iter()
        .any(|source| matches!(source, Source::File(original) if is_same_file(original, path)));
    if is_source || documents.has_file(path)? {
        return Err(IpcError::new(
            IpcErrorCode::OverwritesSource,
            "the destination is one of the files in use",
        ));
    }
    replace_with(path, bytes, |temporary| -> io::Result<()> {
        for source in sources {
            match source {
                Source::File(original) => carry_internet_mark(original, temporary),
                Source::Attachment { .. } => {
                    mark_from_internet(temporary);
                }
            }
        }
        Ok(())
    })
    .map_err(|error| IpcError::io("saving the new file", &error))
}

/// Confere que `bytes` é um PDF do tamanho que o app sabe abrir.
///
/// # Errors
///
/// [`IpcErrorCode::DocumentTooLarge`] ou [`IpcErrorCode::NotAPdf`].
pub fn check_content(bytes: &[u8]) -> Result<(), IpcError> {
    check_size(bytes, MAX_DOCUMENT_BYTES)?;
    if looks_like_pdf(bytes) {
        Ok(())
    } else {
        Err(IpcError::new(IpcErrorCode::NotAPdf, "the new file has no PDF header"))
    }
}

/// O tamanho do arquivo em `path`, ou zero se ele não responde: quem for lê-lo dirá por quê.
pub fn size_of(path: &Path) -> u64 {
    fs::metadata(path).map_or(0, |metadata| metadata.len())
}

/// O nome para o arquivo novo, a partir do primeiro dos `count` que lhe deram páginas.
fn suggested_name(first: &str, count: usize, pages: Option<&str>) -> SafeFileName {
    let stem = Path::new(first).file_stem().unwrap_or_default().to_string_lossy();
    let suffix = match pages.filter(|pages| is_page_list(pages)) {
        _ if count > 1 => "reunido".to_owned(),
        Some(pages) if pages.contains([',', '-']) => format!("páginas {pages}"),
        Some(page) => format!("página {page}"),
        None => "páginas".to_owned(),
    };
    safe_file_name(&format!("{stem} - {suffix}.pdf"))
}

/// Se `pages` é mesmo uma lista de páginas, e curta: ela vem do webview e vira nome de arquivo.
/// As letras são dos números que o documento dá às páginas, como `iii` e `A-1`.
fn is_page_list(pages: &str) -> bool {
    (1..=MAX_PAGES_IN_NAME).contains(&pages.len())
        && pages
            .chars()
            .all(|char| char.is_ascii_alphanumeric() || matches!(char, ',' | '-' | ' '))
}

#[cfg(test)]
mod tests {
    use std::error::Error;
    use std::fs;
    use std::path::PathBuf;

    use pdf_attachments::AttachmentId;

    use super::{ChosenFiles, NewFile, Origin, suggested_name};
    use crate::documents::{DocumentId, Documents};
    use crate::error::{IpcError, IpcErrorCode};
    use crate::fs_ops::mark_from_internet;

    type TestResult = Result<(), Box<dyn Error>>;

    const PDF: &[u8] = b"%PDF-1.7 novo";

    struct Bench {
        dir: tempfile::TempDir,
        documents: Documents,
        files: ChosenFiles,
    }

    impl Bench {
        fn new() -> Result<Self, Box<dyn Error>> {
            Ok(Self {
                dir: tempfile::tempdir()?,
                documents: Documents::default(),
                files: ChosenFiles::default(),
            })
        }

        fn pdf(&self, name: &str) -> Result<PathBuf, Box<dyn Error>> {
            let path = self.dir.path().join(name);
            fs::write(&path, b"%PDF-1.7 original")?;
            Ok(path)
        }

        fn open(&self, name: &str) -> Result<DocumentId, Box<dyn Error>> {
            let path = self.pdf(name)?;
            Ok(self.documents.open_file(self.documents.reserve(), &path)?.id)
        }

        fn attachment(&self) -> Result<DocumentId, IpcError> {
            let name = "certidao.pdf".to_owned();
            let bytes = b"%PDF-1.4".to_vec();
            Ok(self.documents.open_attachment(name, 1, AttachmentId::new(0), bytes)?.id)
        }

        fn new_file(&self, origins: &[Origin]) -> Result<NewFile, IpcError> {
            NewFile::from_origins(&self.documents, &self.files, origins, None)
        }

        /// Se o arquivo novo, de páginas de `origins`, sai com a marca de baixado.
        fn is_marked(&self, origins: &[Origin]) -> Result<bool, Box<dyn Error>> {
            let target = self.dir.path().join("novo.pdf");
            self.new_file(origins)?.write(&self.documents, &target, PDF)?;
            assert_eq!(fs::read(&target)?, PDF);
            let mark = self.dir.path().join("novo.pdf:Zone.Identifier");
            let is_marked = fs::read(&mark).is_ok_and(|mark| mark.starts_with(b"[ZoneTransfer]"));
            fs::remove_file(&target)?;
            let _ = fs::remove_file(mark);
            Ok(is_marked)
        }
    }

    #[test]
    fn the_name_says_what_the_file_is() {
        let name = |first, count, pages| suggested_name(first, count, pages).to_string();
        assert_eq!(name("contrato.pdf", 1, Some("4")), "contrato - página 4.pdf");
        assert_eq!(name("contrato.PDF", 1, Some("1-3, 7")), "contrato - páginas 1-3, 7.pdf");
        assert_eq!(name("manual.pdf", 1, Some("iii")), "manual - página iii.pdf");
        assert_eq!(name("ofício.pdf", 3, None), "ofício - reunido.pdf");
        for pages in ["", "..\\x", "1.exe", &"1, ".repeat(30)] {
            assert_eq!(name("a.pdf", 1, Some(pages)), "a - páginas.pdf", "{pages}");
        }
    }

    #[test]
    fn a_chosen_file_is_the_same_at_every_reading() -> TestResult {
        let bench = Bench::new()?;
        let path = bench.pdf("a.pdf")?;
        let id = bench.files.add(path.clone())?;
        assert_eq!(bench.files.bytes(id)?, b"%PDF-1.7 original");
        assert_eq!(bench.files.bytes(id)?, b"%PDF-1.7 original");
        fs::write(&path, b"%PDF-1.7 outro conteudo")?;
        assert_eq!(
            bench.files.bytes(id).err().map(|error| error.code),
            Some(IpcErrorCode::FileChanged)
        );
        let text = bench.dir.path().join("nota.pdf");
        fs::write(&text, b"isto nao e um PDF")?;
        let text = bench.files.add(text)?;
        assert_ne!(text, id);
        assert_eq!(
            bench.files.bytes(text).err().map(|error| error.code),
            Some(IpcErrorCode::NotAPdf)
        );
        Ok(())
    }

    #[test]
    fn the_new_file_never_replaces_one_in_use() -> TestResult {
        let bench = Bench::new()?;
        let open = bench.open("aberto.pdf")?;
        let chosen = bench.files.add(bench.pdf("escolhido.pdf")?)?;
        let new = bench.new_file(&[Origin::File(chosen)])?;
        for name in ["aberto.pdf", "escolhido.pdf"] {
            let path = bench.dir.path().join(".").join(name);
            let refused = new.write(&bench.documents, &path, PDF);
            assert_eq!(
                refused.err().map(|error| error.code),
                Some(IpcErrorCode::OverwritesSource)
            );
            assert_eq!(fs::read(path)?, b"%PDF-1.7 original", "{name} ficou como estava");
        }
        assert!(bench.documents.close(open, 1)?);
        new.write(&bench.documents, &bench.dir.path().join("aberto.pdf"), PDF)?;
        Ok(())
    }

    #[test]
    fn what_came_from_the_internet_stays_marked() -> TestResult {
        let bench = Bench::new()?;
        let local = Origin::Document(bench.open("local.pdf")?);
        let downloaded = bench.pdf("baixado.pdf")?;
        mark_from_internet(&downloaded);
        let downloaded = Origin::File(bench.files.add(downloaded)?);
        let attachment = Origin::Document(bench.attachment()?);
        for (origins, expected) in [
            (vec![local], false),
            (vec![downloaded], true),
            (vec![attachment], true),
            (vec![downloaded, local], true),
            (vec![local, attachment], true),
        ] {
            assert_eq!(bench.is_marked(&origins)?, expected, "{origins:?}");
        }
        Ok(())
    }

    #[test]
    fn only_a_pdf_from_known_origins_is_written() -> TestResult {
        let bench = Bench::new()?;
        for origins in [
            vec![],
            vec![Origin::File(0)],
            vec![Origin::File(u64::MAX)],
            vec![Origin::Document(9)],
        ] {
            assert!(bench.new_file(&origins).is_err(), "{origins:?}");
        }
        let open = bench.open("a.pdf")?;
        let target = bench.dir.path().join("novo.pdf");
        let written = bench
            .new_file(&[Origin::Document(open)])?
            .write(&bench.documents, &target, b"MZ\x90");
        assert_eq!(written.err().map(|error| error.code), Some(IpcErrorCode::NotAPdf));
        assert!(!target.exists());
        Ok(())
    }
}
