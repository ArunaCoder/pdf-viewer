//! Os documentos abertos: os bytes de cada PDF, de onde ele veio e o índice dos anexos.
//!
//! O webview nunca recebe caminho de arquivo para agir sobre ele: recebe um
//! [`DocumentId`], e cada comando resolve o id aqui. Um PDF aberto a partir de um anexo é
//! um documento como outro qualquer, com bytes próprios — fechar o documento de onde ele
//! saiu não o afeta.
//!
//! O índice dos anexos é lido na primeira vez que o painel o pede, e não na abertura: o
//! documento cifrado precisa da senha que a pessoa dá ao pdf.js, e o sem anexos não deve
//! pagar pela leitura para desenhar a primeira página.

use std::collections::BTreeMap;
use std::fs::File;
use std::io::Read as _;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use pdf_attachments::kind::looks_like_pdf;
use pdf_attachments::{AttachmentId, AttachmentIndex, ExtractError, ExtractLimits, Extracted, Integrity, OpenError};

use crate::error::{IpcError, IpcErrorCode};
use crate::file_version::FileVersion;
use crate::saving::is_same_file;

/// O maior PDF que o visualizador carrega. Os bytes ficam na memória do processo e
/// atravessam o IPC uma vez para o pdf.js; acima disso o custo deixa de ser razoável.
pub const MAX_DOCUMENT_BYTES: u64 = 1024 * 1024 * 1024;

/// O máximo que os documentos abertos somam. Cada um fica inteiro na memória daqui e outra
/// vez na do webview, que o desenha: acima disto uma máquina comum fica sem nenhuma, e o
/// sistema derruba o app com tudo o que estiver por salvar.
pub const MAX_OPEN_BYTES: u64 = 2 * MAX_DOCUMENT_BYTES;

/// A identidade de um documento aberto nesta sessão do app.
pub type DocumentId = u64;

/// De onde o documento veio.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Source {
    /// Um arquivo em disco.
    File(PathBuf),
    /// Um anexo PDF de outro documento.
    Attachment {
        /// O documento que contém o anexo.
        parent: DocumentId,
        /// O anexo dentro dele.
        attachment: AttachmentId,
    },
}

/// Um documento aberto.
pub struct OpenDocument {
    /// A identidade do documento.
    pub id: DocumentId,
    /// O nome para exibir.
    pub name: String,
    /// De onde veio.
    pub source: Source,
    /// Os bytes do PDF: os da abertura ou, depois de salvar, os que foram gravados.
    ///
    /// Um `Arc<[u8]>` os copiaria ao nascer, e abrir custaria o dobro do arquivo.
    pub bytes: Arc<Vec<u8>>,
    /// O arquivo em disco quando `bytes` foi lido dele ou gravado nele. É `None` no que veio
    /// de um anexo e no arquivo gravado que não se deixou consultar em seguida.
    version: Option<FileVersion>,
    /// O tamanho do PDF como foi aberto. Tudo o que se grava sobre ele nesta sessão é
    /// acréscimo a este começo, que é o que o visualizador do webview tem carregado.
    opened_len: usize,
    index: OnceLock<Arc<AttachmentIndex>>,
    /// O que a conferência concluiu de cada anexo já extraído. Conferir é extrair de novo, e
    /// nada muda [`Self::opened_bytes`].
    checked: Arc<Mutex<BTreeMap<AttachmentId, Integrity>>>,
}

impl std::fmt::Debug for OpenDocument {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("OpenDocument")
            .field("id", &self.id)
            .field("source", &self.source)
            .field("bytes", &self.bytes.len())
            .field("attachments_read", &self.index.get().is_some())
            .finish_non_exhaustive()
    }
}

impl OpenDocument {
    /// O índice dos anexos, lido na primeira chamada que dá certo e guardado para as
    /// seguintes. `password` só conta enquanto o índice não foi lido.
    ///
    /// Ele diz onde está cada anexo em [`Self::opened_bytes`], e é delas que se extrai: uma
    /// gravação troca o que vem depois, e as posições mudariam.
    ///
    /// # Errors
    ///
    /// O [`OpenError`] da leitura, que não é guardado: a próxima chamada, com outra senha,
    /// tenta de novo.
    pub fn attachments(&self, password: Option<&str>) -> Result<Arc<AttachmentIndex>, OpenError> {
        if let Some(index) = self.index.get() {
            return Ok(Arc::clone(index));
        }
        let index = Arc::new(AttachmentIndex::open(self.opened_bytes(), password)?);
        // Duas leituras simultâneas: fica a primeira gravada, e as duas são equivalentes.
        Ok(Arc::clone(self.index.get_or_init(|| index)))
    }

    /// O índice, se já foi lido.
    pub fn attachments_if_read(&self) -> Option<Arc<AttachmentIndex>> {
        self.index.get().cloned()
    }

    /// O anexo `id`, de `index`, que é o deste documento.
    ///
    /// # Errors
    ///
    /// Os de [`AttachmentIndex::extract`].
    pub fn extract(
        &self,
        index: &AttachmentIndex,
        id: AttachmentId,
        limits: ExtractLimits,
    ) -> Result<Extracted, ExtractError> {
        let extracted = index.extract(self.opened_bytes(), id, limits)?;
        if let Ok(mut checked) = self.checked.lock() {
            checked.insert(id, extracted.integrity);
        }
        Ok(extracted)
    }

    /// O que a conferência do anexo `id` concluiu, se ele já foi extraído.
    pub fn checked(&self, id: AttachmentId) -> Option<Integrity> {
        self.checked.lock().ok()?.get(&id).copied()
    }

    /// Os bytes do PDF como foi aberto, que nenhuma gravação desta sessão altera.
    pub fn opened_bytes(&self) -> &[u8] {
        self.bytes.get(..self.opened_len).unwrap_or(&self.bytes)
    }

    /// O tamanho do PDF em bytes.
    pub fn size(&self) -> u64 {
        byte_count(&self.bytes)
    }
}

fn byte_count(bytes: &[u8]) -> u64 {
    u64::try_from(bytes.len()).unwrap_or(u64::MAX)
}

/// Um documento aberto, e o quanto a página sabe dele.
struct Entry {
    document: Arc<OpenDocument>,
    /// Quantas vezes ele foi entregue à página. O arquivo pedido de novo entrega o documento que
    /// já existe, e a entrega pode estar a caminho quando a página pede para fechá-lo.
    deliveries: u32,
}

impl Entry {
    fn deliver(&mut self) -> Arc<OpenDocument> {
        self.deliveries += 1;
        Arc::clone(&self.document)
    }
}

/// O registro dos documentos abertos.
pub struct Documents {
    next_id: AtomicU64,
    /// Na ordem dos ids, que é a ordem em que os documentos foram pedidos.
    open: Mutex<BTreeMap<DocumentId, Entry>>,
    /// Os bytes dos que ainda estão sendo lidos. Vários se leem ao mesmo tempo, e cada um
    /// só veria os que já terminaram.
    reading: AtomicU64,
    max_open_bytes: u64,
}

impl Default for Documents {
    fn default() -> Self {
        Self {
            next_id: AtomicU64::default(),
            open: Mutex::default(),
            reading: AtomicU64::default(),
            max_open_bytes: MAX_OPEN_BYTES,
        }
    }
}

/// O lugar de um documento que ainda está sendo lido, devolvido quando ele entra no registro
/// ou deixa de abrir.
struct Room<'a> {
    reading: &'a AtomicU64,
    bytes: u64,
}

impl Drop for Room<'_> {
    fn drop(&mut self) {
        self.reading.fetch_sub(self.bytes, Ordering::Relaxed);
    }
}

impl Documents {
    /// Reserva o id do documento que vai ser aberto. Reservar no pedido, e não quando a
    /// leitura termina, é o que faz o id guardar a ordem em que os arquivos foram pedidos,
    /// mesmo que o mais lento chegue por último.
    pub fn reserve(&self) -> DocumentId {
        self.next_id.fetch_add(1, Ordering::Relaxed) + 1
    }

    /// Abre o PDF em `path` com o id reservado `id`. O arquivo que já está aberto, e não
    /// mudou desde então, devolve o documento que existe, com o id dele.
    ///
    /// # Errors
    ///
    /// Arquivo que não se lê, maior que [`MAX_DOCUMENT_BYTES`] ou que não é PDF, e
    /// [`IpcErrorCode::TooMuchOpen`].
    pub fn open_file(&self, id: DocumentId, path: &Path) -> Result<Arc<OpenDocument>, IpcError> {
        let file = File::open(path).map_err(|error| IpcError::reading(path, &error))?;
        let version = FileVersion::of(&file).map_err(|error| IpcError::reading(path, &error))?;
        if version.size > MAX_DOCUMENT_BYTES {
            return Err(too_large(path));
        }
        let room = {
            let mut open = self.lock()?;
            if let Some(existing) = find_file(&mut open, path, &version) {
                return Ok(existing.deliver());
            }
            self.room_for(&open, version.size)?
        };
        let bytes = read_capped(file, path, version.size)?;
        let name = path.file_name().map_or_else(
            || path.display().to_string(),
            |name| name.to_string_lossy().into_owned(),
        );
        let document = OpenDocument {
            id,
            name,
            source: Source::File(path.to_path_buf()),
            opened_len: bytes.len(),
            bytes: Arc::new(bytes),
            version: Some(version),
            index: OnceLock::new(),
            checked: Arc::default(),
        };
        self.register(document, room)
    }

    /// Abre como documento os bytes de um anexo PDF; o anexo que já está aberto devolve o
    /// documento que existe.
    ///
    /// # Errors
    ///
    /// Bytes que não são PDF, e [`IpcErrorCode::TooMuchOpen`].
    pub fn open_attachment(
        &self,
        name: String,
        parent: DocumentId,
        attachment: AttachmentId,
        bytes: Vec<u8>,
    ) -> Result<Arc<OpenDocument>, IpcError> {
        let source = Source::Attachment { parent, attachment };
        let room = {
            let mut open = self.lock()?;
            if let Some(existing) = find_source(&mut open, &source) {
                return Ok(existing.deliver());
            }
            self.room_for(&open, byte_count(&bytes))?
        };
        let document = OpenDocument {
            id: self.reserve(),
            name,
            source,
            opened_len: bytes.len(),
            bytes: Arc::new(bytes),
            version: None,
            index: OnceLock::new(),
            checked: Arc::default(),
        };
        self.register(document, room)
    }

    /// Reserva lugar para mais `bytes` ao lado do que já está em `open`.
    fn room_for(&self, open: &BTreeMap<DocumentId, Entry>, bytes: u64) -> Result<Room<'_>, IpcError> {
        let reading = self.reading.fetch_add(bytes, Ordering::Relaxed);
        let room = Room {
            reading: &self.reading,
            bytes,
        };
        let held: u64 = open.values().map(|entry| entry.document.size()).sum();
        if held.saturating_add(reading).saturating_add(bytes) <= self.max_open_bytes {
            return Ok(room);
        }
        Err(IpcError::new(
            IpcErrorCode::TooMuchOpen,
            format!(
                "{bytes} more bytes would exceed the {} of all open documents",
                self.max_open_bytes
            ),
        ))
    }

    /// Guarda o documento — ou devolve o que já está aberto da mesma origem. Procurar e
    /// guardar sob a mesma trava é o que impede dois pedidos simultâneos do mesmo arquivo
    /// de abrirem duas vezes. O lugar que ele ocupava em `room` passa a ser contado com ele.
    fn register(&self, document: OpenDocument, room: Room<'_>) -> Result<Arc<OpenDocument>, IpcError> {
        if !looks_like_pdf(&document.bytes) {
            return Err(IpcError::new(
                IpcErrorCode::NotAPdf,
                format!("{} has no PDF header", document.name),
            ));
        }
        let mut open = self.lock()?;
        let existing = match (&document.source, &document.version) {
            (Source::File(path), Some(version)) => find_file(&mut open, path, version),
            (source, _) => find_source(&mut open, source),
        };
        if let Some(existing) = existing {
            return Ok(existing.deliver());
        }
        let id = document.id;
        let mut entry = Entry {
            document: Arc::new(document),
            deliveries: 0,
        };
        let document = entry.deliver();
        open.insert(id, entry);
        // Ainda sob a trava: ninguém pode somar o documento e o lugar dele.
        drop(room);
        drop(open);
        Ok(document)
    }

    /// Os documentos abertos, na ordem em que foram pedidos, para a página que acabou de subir:
    /// das entregas feitas à anterior, nenhuma vale.
    ///
    /// # Errors
    ///
    /// Trava envenenada.
    pub fn deliver_all(&self) -> Result<Vec<Arc<OpenDocument>>, IpcError> {
        let deliver = |entry: &mut Entry| {
            entry.deliveries = 0;
            entry.deliver()
        };
        Ok(self.lock()?.values_mut().map(deliver).collect())
    }

    /// Se algum documento aberto é o arquivo em `path`.
    ///
    /// # Errors
    ///
    /// Trava envenenada.
    pub fn has_file(&self, path: &Path) -> Result<bool, IpcError> {
        let sources: Vec<Source> = self
            .lock()?
            .values()
            .map(|entry| entry.document.source.clone())
            .collect();
        Ok(sources
            .iter()
            .any(|source| matches!(source, Source::File(open) if is_same_file(open, path))))
    }

    /// O documento `id`.
    ///
    /// # Errors
    ///
    /// [`IpcErrorCode::UnknownDocument`] se ele não está aberto.
    pub fn get(&self, id: DocumentId) -> Result<Arc<OpenDocument>, IpcError> {
        let open = self.lock()?;
        let document = open.get(&id).map(|entry| Arc::clone(&entry.document));
        drop(open);
        document.ok_or_else(|| not_open(id))
    }

    /// Troca os bytes do documento pelos que acabaram de ser gravados no arquivo dele, que é
    /// agora o de versão `version`: gravar troca o arquivo por outro, e é o novo que, pedido
    /// de novo, tem de levar a este documento.
    ///
    /// Só entra aqui o que passou por [`crate::saving::check_edit`]: o começo é o mesmo, e
    /// por isso o índice dos anexos já lido continua valendo.
    ///
    /// # Errors
    ///
    /// [`IpcErrorCode::UnknownDocument`] se ele foi fechado enquanto se gravava.
    pub fn replace_content(
        &self,
        id: DocumentId,
        bytes: impl Into<Arc<Vec<u8>>>,
        version: Option<FileVersion>,
    ) -> Result<(), IpcError> {
        let bytes = bytes.into();
        // Sob uma trava só: o documento fechado no meio-tempo não pode voltar a existir.
        let mut open = self.lock()?;
        let document = &mut open.get_mut(&id).ok_or_else(|| not_open(id))?.document;
        *document = Arc::new(OpenDocument {
            id,
            name: document.name.clone(),
            source: document.source.clone(),
            opened_len: document.opened_len,
            bytes,
            version,
            index: document.index.clone(),
            checked: Arc::clone(&document.checked),
        });
        drop(open);
        Ok(())
    }

    /// Fecha o documento `id`; os bytes são liberados quando o último comando em curso
    /// sobre ele termina. Devolve se ele foi fechado.
    ///
    /// `seen` é quantas entregas dele a página já recebeu. Com uma a caminho, ele fica: quem
    /// pediu o arquivo de novo no instante em que a aba fechava vai recebê-lo por este id.
    ///
    /// # Errors
    ///
    /// Trava envenenada.
    pub fn close(&self, id: DocumentId, seen: u32) -> Result<bool, IpcError> {
        let mut open = self.lock()?;
        let is_on_its_way = open.get(&id).is_some_and(|entry| entry.deliveries > seen);
        Ok(!is_on_its_way && open.remove(&id).is_some())
    }

    fn lock(&self) -> Result<std::sync::MutexGuard<'_, BTreeMap<DocumentId, Entry>>, IpcError> {
        self.open
            .lock()
            .map_err(|_| IpcError::internal("the document registry lock is poisoned"))
    }
}

fn not_open(id: DocumentId) -> IpcError {
    IpcError::new(IpcErrorCode::UnknownDocument, format!("document {id} is not open"))
}

/// O documento já aberto de `source`, quando ela o identifica sozinha.
fn find_source<'o>(open: &'o mut BTreeMap<DocumentId, Entry>, source: &Source) -> Option<&'o mut Entry> {
    open.values_mut().find(|entry| entry.document.source == *source)
}

/// O documento já aberto do arquivo `path` na versão `version`.
fn find_file<'o>(
    open: &'o mut BTreeMap<DocumentId, Entry>,
    path: &Path,
    version: &FileVersion,
) -> Option<&'o mut Entry> {
    open.values_mut()
        .find(|entry| match (&entry.document.source, &entry.document.version) {
            (Source::File(open_path), Some(open_version)) => open_version.is_same(open_path, version, path),
            _ => false,
        })
}

fn too_large(path: &Path) -> IpcError {
    IpcError::new(
        IpcErrorCode::DocumentTooLarge,
        format!("{} exceeds {MAX_DOCUMENT_BYTES} bytes", path.display()),
    )
}

/// Os bytes e a versão do arquivo em `path`, sem abri-lo como documento.
///
/// # Errors
///
/// Arquivo que não se lê ou maior que [`MAX_DOCUMENT_BYTES`].
pub fn read_file(path: &Path) -> Result<(Vec<u8>, FileVersion), IpcError> {
    let failed = |error: std::io::Error| IpcError::reading(path, &error);
    let file = File::open(path).map_err(failed)?;
    let version = FileVersion::of(&file).map_err(failed)?;
    if version.size > MAX_DOCUMENT_BYTES {
        return Err(too_large(path));
    }
    Ok((read_capped(file, path, version.size)?, version))
}

/// Lê `file` inteiro, com lugar para os `declared` bytes que os metadados davam.
///
/// O teto vale para o arquivo que cresce durante a leitura: ela para um byte depois de
/// [`MAX_DOCUMENT_BYTES`], em vez de confiar no tamanho de antes.
fn read_capped(file: File, path: &Path, declared: u64) -> Result<Vec<u8>, IpcError> {
    let mut bytes = Vec::with_capacity(usize::try_from(declared).unwrap_or(0));
    file.take(MAX_DOCUMENT_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| IpcError::reading(path, &error))?;
    if byte_count(&bytes) > MAX_DOCUMENT_BYTES {
        return Err(too_large(path));
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use std::assert_matches;
    use std::error::Error;
    use std::fs;
    use std::sync::atomic::Ordering;

    use pdf_attachments::AttachmentId;

    use super::{Documents, Source};
    use crate::error::IpcErrorCode;

    type TestResult = Result<(), Box<dyn Error>>;

    #[test]
    fn a_file_is_opened_by_id_and_closed() -> TestResult {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("contrato.pdf");
        fs::write(&path, b"%PDF-1.7\n%%EOF")?;
        let documents = Documents::default();

        let document = documents.open_file(documents.reserve(), &path)?;
        assert_eq!(document.name, "contrato.pdf");
        assert_eq!(document.source, Source::File(path));
        assert_eq!(documents.get(document.id)?.size(), 14);

        assert!(documents.close(document.id, 1)?);
        assert_matches!(documents.get(document.id), Err(error) if error.code == IpcErrorCode::UnknownDocument);
        Ok(())
    }

    #[test]
    fn what_is_not_a_pdf_is_refused() -> TestResult {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("planilha.pdf");
        fs::write(&path, b"PK\x03\x04")?;
        let documents = Documents::default();
        assert_matches!(documents.open_file(documents.reserve(), &path), Err(error) if error.code == IpcErrorCode::NotAPdf);
        let from_attachment = documents.open_attachment("x.pdf".to_owned(), 1, AttachmentId::new(0), b"texto".to_vec());
        assert_matches!(from_attachment, Err(error) if error.code == IpcErrorCode::NotAPdf);
        Ok(())
    }

    #[test]
    fn a_missing_file_is_file_not_found() -> TestResult {
        let dir = tempfile::tempdir()?;
        let result = Documents::default().open_file(1, &dir.path().join("sumiu.pdf"));
        assert_matches!(result, Err(error) if error.code == IpcErrorCode::FileNotFound);
        Ok(())
    }

    #[test]
    fn the_file_already_open_is_not_opened_again() -> TestResult {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("contrato.pdf");
        fs::write(&path, b"%PDF-1.7 um")?;
        let documents = Documents::default();
        let first = documents.open_file(documents.reserve(), &path)?;
        let again = documents.open_file(documents.reserve(), &path)?;
        assert_eq!(again.id, first.id);

        // O programa que gerou o PDF gravou outra versão: a pessoa quer ver a nova, e a
        // aba antiga pode ter um formulário preenchido.
        fs::write(&path, b"%PDF-1.7 dois, maior")?;
        let newer = documents.open_file(documents.reserve(), &path)?;
        assert_ne!(newer.id, first.id);
        assert_eq!(documents.deliver_all()?.len(), 2);

        documents.close(newer.id, 1)?;
        let reopened = documents.open_file(documents.reserve(), &path)?;
        assert_ne!(reopened.id, newer.id, "o documento fechado não volta");
        Ok(())
    }

    #[test]
    fn a_file_asked_for_while_its_tab_closes_stays_open() -> TestResult {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("contrato.pdf");
        fs::write(&path, b"%PDF-1.7")?;
        let documents = Documents::default();
        let first = documents.open_file(documents.reserve(), &path)?.id;
        // A página fecha a aba sem ter recebido ainda a resposta ao segundo pedido.
        assert_eq!(documents.open_file(documents.reserve(), &path)?.id, first);
        assert!(!documents.close(first, 1)?);
        assert_eq!(
            documents.get(first)?.name,
            "contrato.pdf",
            "a aba que vai nascer o acha"
        );
        assert!(documents.close(first, 2)?, "fechada de novo, ele sai");

        // A página que recarrega recebe tudo de uma vez, e conta daí.
        let second = documents.open_file(documents.reserve(), &path)?.id;
        documents.open_file(documents.reserve(), &path)?;
        documents.deliver_all()?;
        assert!(documents.close(second, 1)?);
        Ok(())
    }

    #[test]
    fn simultaneous_requests_for_one_file_open_one_document() -> TestResult {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("contrato.pdf");
        fs::write(&path, b"%PDF-1.7")?;
        let documents = Documents::default();
        std::thread::scope(|scope| {
            for _ in 0..8 {
                scope.spawn(|| documents.open_file(documents.reserve(), &path));
            }
        });
        assert_eq!(documents.deliver_all()?.len(), 1);
        Ok(())
    }

    #[test]
    fn the_attachment_already_open_is_not_opened_again() -> TestResult {
        let documents = Documents::default();
        let open = |attachment| {
            documents.open_attachment(
                "a.pdf".to_owned(),
                7,
                AttachmentId::new(attachment),
                b"%PDF-1.4".to_vec(),
            )
        };
        assert_eq!(open(0)?.id, open(0)?.id);
        assert_ne!(open(0)?.id, open(1)?.id);
        Ok(())
    }

    #[test]
    fn the_documents_keep_the_order_they_were_asked_for() -> TestResult {
        let dir = tempfile::tempdir()?;
        let documents = Documents::default();
        let (slow, fast) = (documents.reserve(), documents.reserve());
        for (id, name) in [(fast, "rapido.pdf"), (slow, "lento.pdf")] {
            let path = dir.path().join(name);
            fs::write(&path, b"%PDF-1.7")?;
            documents.open_file(id, &path)?;
        }
        let names: Vec<String> = documents
            .deliver_all()?
            .iter()
            .map(|document| document.name.clone())
            .collect();
        assert_eq!(names, ["lento.pdf", "rapido.pdf"]);
        Ok(())
    }

    #[test]
    fn saving_changes_the_bytes_and_keeps_what_was_opened() -> TestResult {
        let documents = Documents::default();
        let opened = documents.open_attachment("a.pdf".to_owned(), 0, AttachmentId::new(0), b"%PDF-1.4".to_vec())?;
        for content in [b"%PDF-1.4 mais".to_vec(), b"%PDF-1.4 outra coisa".to_vec()] {
            documents.replace_content(opened.id, content.clone(), None)?;
            let current = documents.get(opened.id)?;
            assert_eq!(*current.bytes, content);
            assert_eq!(
                current.opened_bytes(),
                b"%PDF-1.4",
                "o começo continua o do arquivo como foi aberto"
            );
        }
        documents.close(opened.id, 1)?;
        assert_matches!(
            documents.replace_content(opened.id, b"%PDF-1.4".to_vec(), None),
            Err(error) if error.code == IpcErrorCode::UnknownDocument
        );
        Ok(())
    }

    #[test]
    fn what_is_open_has_a_total_ceiling() -> TestResult {
        let dir = tempfile::tempdir()?;
        let documents = Documents {
            max_open_bytes: 20,
            ..Documents::default()
        };
        let open = |name: &str| {
            let path = dir.path().join(name);
            if !path.exists() {
                fs::write(&path, b"%PDF-1.7")?;
            }
            Ok::<_, Box<dyn Error>>(documents.open_file(documents.reserve(), &path))
        };
        let first = open("um.pdf")??;
        open("dois.pdf")??;
        assert_matches!(open("tres.pdf")?, Err(error) if error.code == IpcErrorCode::TooMuchOpen);
        let from_attachment = documents.open_attachment("x.pdf".to_owned(), 1, AttachmentId::new(0), vec![b' '; 5]);
        assert_matches!(from_attachment, Err(error) if error.code == IpcErrorCode::TooMuchOpen);

        assert_eq!(open("um.pdf")??.id, first.id, "o que já está aberto não pede lugar");
        assert!(documents.close(first.id, 2)?);
        open("tres.pdf")??;
        assert_eq!(documents.reading.load(Ordering::Relaxed), 0, "todo lugar foi devolvido");
        Ok(())
    }

    #[test]
    fn documents_read_at_the_same_time_share_the_ceiling() -> TestResult {
        let documents = Documents {
            max_open_bytes: 20,
            ..Documents::default()
        };
        let open = documents.lock()?;
        let first = documents.room_for(&open, 12)?;
        assert!(
            documents.room_for(&open, 12).is_err(),
            "o primeiro ainda está sendo lido"
        );
        drop(first);
        assert!(documents.room_for(&open, 12).is_ok(), "ele deixou de abrir");
        drop(open);
        Ok(())
    }

    #[test]
    fn ids_are_never_reused_within_a_session() -> TestResult {
        let documents = Documents::default();
        let first = documents.open_attachment("a.pdf".to_owned(), 0, AttachmentId::new(0), b"%PDF-1.4".to_vec())?;
        documents.close(first.id, 1)?;
        let second = documents.open_attachment("b.pdf".to_owned(), 0, AttachmentId::new(0), b"%PDF-1.4".to_vec())?;
        assert_ne!(
            first.id, second.id,
            "um id fechado não volta a apontar para outro documento"
        );
        Ok(())
    }
}
