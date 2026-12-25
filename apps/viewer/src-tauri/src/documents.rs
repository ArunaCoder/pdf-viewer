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
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};

use pdf_attachments::kind::looks_like_pdf;
use pdf_attachments::{AttachmentId, AttachmentIndex, ExtractError, ExtractLimits, Extracted, Integrity, OpenError};

use crate::error::{IpcError, IpcErrorCode};
use crate::file_version::{FileVersion, same_path};
use crate::saving::is_same_file;
use crate::search_budget::SearchBudget;

/// O maior PDF que o visualizador carrega. Os bytes ficam na memória do processo; acima disso
/// o custo deixa de ser razoável.
pub const MAX_DOCUMENT_BYTES: u64 = 1024 * 1024 * 1024;

/// O maior PDF que atravessa o IPC inteiro. Do que passa disto, a página pede as faixas de que
/// precisa: a primeira tela não espera pelo arquivo todo, e ele não ocupa a memória de novo lá.
/// Abaixo, uma travessia só abre quase no mesmo tempo, e a busca e o salvar, que precisam do
/// arquivo todo, ficam várias vezes mais rápidos.
const MAX_WHOLE_BYTES: u64 = 192 * 1024 * 1024;

/// O máximo que uma faixa leva: a thread da janela a copia no caminho (vide [`crate::ipc`]).
pub const MAX_RANGE_BYTES: u64 = 8 * 1024 * 1024;

/// Onde o fim do PDF, que diz onde está o resto, tem de aparecer.
const TAIL_BYTES: usize = 64 * 1024;

/// O máximo que os documentos abertos somam. Cada um fica inteiro na memória daqui e pode ficar
/// outra vez na do webview, que o desenha: acima disto uma máquina comum fica sem nenhuma, e o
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
#[derive(Clone)]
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
    /// Quanto a busca nos anexos já extraiu.
    pub search_budget: Arc<SearchBudget>,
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

    /// O arquivo em disco de que `bytes` é o conteúdo, se o app sabe qual é.
    pub const fn version(&self) -> Option<&FileVersion> {
        self.version.as_ref()
    }

    /// O tamanho do PDF em bytes.
    pub fn size(&self) -> u64 {
        byte_count(&self.bytes)
    }

    /// Se a página lê este documento por faixas, em vez de o receber inteiro.
    pub fn is_read_in_ranges(&self) -> bool {
        fits_ranges(&self.bytes, MAX_WHOLE_BYTES)
    }

    /// Os bytes de `begin` até antes de `end`.
    ///
    /// # Errors
    ///
    /// [`IpcErrorCode::Internal`] se a faixa sai do documento ou passa de [`MAX_RANGE_BYTES`]: a
    /// página nunca pede uma dessas.
    pub fn range(&self, begin: u64, end: u64) -> Result<&[u8], IpcError> {
        usize::try_from(begin)
            .ok()
            .zip(usize::try_from(end).ok())
            .and_then(|(begin, end)| self.bytes.get(begin..end))
            .filter(|bytes| byte_count(bytes) <= MAX_RANGE_BYTES)
            .ok_or_else(|| IpcError::internal(format!("bytes {begin} to {end} of document {} were refused", self.id)))
    }
}

/// Se vale a pena ler por faixas o PDF `bytes`, quando o maior que vai inteiro tem `max_whole`.
///
/// O que perdeu o fim vai inteiro: o pdf.js o procura de trás para a frente, recomeça a procura a
/// cada faixa que chega, e num arquivo deste tamanho não terminaria.
fn fits_ranges(bytes: &[u8], max_whole: u64) -> bool {
    const END: &[u8] = b"startxref";
    let tail = bytes.get(bytes.len().saturating_sub(TAIL_BYTES)..).unwrap_or(bytes);
    byte_count(bytes) > max_whole && tail.windows(END.len()).any(|window| window == END)
}

/// Quantos bytes há em `bytes`.
pub fn byte_count(bytes: &[u8]) -> u64 {
    u64::try_from(bytes.len()).unwrap_or(u64::MAX)
}

/// Um documento da página.
#[derive(Debug, Clone)]
pub enum Entry {
    Open(Arc<OpenDocument>),
    /// Um arquivo que só é lido quando alguém precisa dele: a aba da última vez que a pessoa
    /// ainda não escolheu.
    Waiting(PathBuf),
}

impl Entry {
    /// Quanto ele ocupa na memória.
    fn size(&self) -> u64 {
        match self {
            Self::Open(document) => document.size(),
            Self::Waiting(_) => 0,
        }
    }
}

/// Um documento, e o quanto a página sabe dele.
struct Registered {
    entry: Entry,
    /// Quantas vezes ele foi entregue à página. O arquivo pedido de novo entrega o documento que
    /// já existe, e a entrega pode estar a caminho quando a página pede para fechá-lo.
    deliveries: u32,
}

/// Os documentos, na ordem dos ids, que é a ordem em que foram pedidos.
type Registry = BTreeMap<DocumentId, Registered>;

/// O registro dos documentos abertos.
pub struct Documents {
    next_id: AtomicU64,
    entries: Mutex<Registry>,
    /// Os bytes dos que ainda estão sendo lidos. Vários se leem ao mesmo tempo, e cada um
    /// só veria os que já terminaram.
    reading: AtomicU64,
    max_open_bytes: u64,
}

impl Default for Documents {
    fn default() -> Self {
        Self {
            next_id: AtomicU64::default(),
            entries: Mutex::default(),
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
        let (file, version) = open_version(path)?;
        let room = {
            let mut entries = self.lock()?;
            if let Some(open) = deliver_open(&mut entries, |open| is_file(open, path, &version)) {
                return Ok(open);
            }
            self.room_for(&entries, version.size)?
        };
        self.register(read_document(id, path, file, version)?, room)
    }

    /// Deixa o arquivo `path` à espera, sem ir ao disco, e devolve o id dele.
    ///
    /// # Errors
    ///
    /// Trava envenenada.
    pub fn postpone(&self, path: PathBuf) -> Result<DocumentId, IpcError> {
        let id = self.reserve();
        let entry = Entry::Waiting(path);
        self.lock()?.insert(id, Registered { entry, deliveries: 0 });
        Ok(id)
    }

    /// Lê o arquivo do documento `id`, que esperava por isso. A falha o deixa à espera: a
    /// unidade pode voltar, e a pessoa pode fechar outro documento.
    fn open_waiting(&self, id: DocumentId, path: &Path) -> Result<Arc<OpenDocument>, IpcError> {
        let (file, version) = open_version(path)?;
        let room = self.room_for(&*self.lock()?, version.size)?;
        let document = Arc::new(checked(read_document(id, path, file, version)?)?);
        let mut entries = self.lock()?;
        let entry = &mut entries.get_mut(&id).ok_or_else(|| not_open(id))?.entry;
        // Outro pedido pode ter chegado primeiro: os dois são do mesmo documento.
        if let Entry::Open(first) = entry {
            return Ok(Arc::clone(first));
        }
        *entry = Entry::Open(Arc::clone(&document));
        // Ainda sob a trava: ninguém pode somar o documento e o lugar dele.
        drop(room);
        drop(entries);
        Ok(document)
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
            let mut entries = self.lock()?;
            if let Some(open) = deliver_open(&mut entries, |open| open.source == source) {
                return Ok(open);
            }
            self.room_for(&entries, byte_count(&bytes))?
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
            search_budget: Arc::default(),
        };
        self.register(document, room)
    }

    /// Reserva lugar para mais `bytes` ao lado do que já está em `entries`.
    fn room_for(&self, entries: &Registry, bytes: u64) -> Result<Room<'_>, IpcError> {
        let reading = self.reading.fetch_add(bytes, Ordering::Relaxed);
        let room = Room {
            reading: &self.reading,
            bytes,
        };
        let held: u64 = entries.values().map(|registered| registered.entry.size()).sum();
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
        let mut document = checked(document)?;
        let mut entries = self.lock()?;
        let existing = deliver_open(&mut entries, |open| match (&document.source, &document.version) {
            (Source::File(path), Some(version)) => is_file(open, path, version),
            (source, _) => open.source == *source,
        });
        if let Some(existing) = existing {
            return Ok(existing);
        }
        // O arquivo que esperava abre na aba que já é dele.
        let (id, deliveries) = find_waiting(&entries, &document.source).unwrap_or((document.id, 0));
        document.id = id;
        let document = Arc::new(document);
        let registered = Registered {
            entry: Entry::Open(Arc::clone(&document)),
            deliveries: deliveries + 1,
        };
        entries.insert(id, registered);
        // Ainda sob a trava: ninguém pode somar o documento e o lugar dele.
        drop(room);
        drop(entries);
        Ok(document)
    }

    /// Os documentos da página, os abertos e os que esperam, na ordem em que foram pedidos,
    /// para a página que acabou de subir: das entregas feitas à anterior, nenhuma vale.
    ///
    /// # Errors
    ///
    /// Trava envenenada.
    pub fn deliver_all(&self) -> Result<Vec<(DocumentId, Entry)>, IpcError> {
        let deliver = |(id, registered): (&DocumentId, &mut Registered)| {
            registered.deliveries = 1;
            (*id, registered.entry.clone())
        };
        Ok(self.lock()?.iter_mut().map(deliver).collect())
    }

    /// Se algum documento da página é o arquivo em `path`.
    ///
    /// # Errors
    ///
    /// Trava envenenada.
    pub fn has_file(&self, path: &Path) -> Result<bool, IpcError> {
        let entries: Vec<Entry> = self
            .lock()?
            .values()
            .map(|registered| registered.entry.clone())
            .collect();
        Ok(entries.iter().any(|entry| match entry {
            Entry::Open(document) => matches!(&document.source, Source::File(open) if is_same_file(open, path)),
            // O que espera não se procura no disco: a unidade dele pode não responder.
            Entry::Waiting(waiting) => same_path(waiting, path),
        }))
    }

    /// Os documentos `ids`, para a página que ainda não os conhece.
    ///
    /// # Errors
    ///
    /// Trava envenenada.
    pub fn deliver(&self, ids: &[DocumentId]) -> Result<Vec<(DocumentId, Entry)>, IpcError> {
        let mut entries = self.lock()?;
        let delivered = ids
            .iter()
            .filter_map(|id| {
                let registered = entries.get_mut(id)?;
                registered.deliveries += 1;
                Some((*id, registered.entry.clone()))
            })
            .collect();
        drop(entries);
        Ok(delivered)
    }

    /// Os ids dos documentos da página.
    ///
    /// # Errors
    ///
    /// Trava envenenada.
    pub fn ids(&self) -> Result<Vec<DocumentId>, IpcError> {
        Ok(self.lock()?.keys().copied().collect())
    }

    /// De onde veio o documento `id`; `None` se ele não está aqui.
    ///
    /// # Errors
    ///
    /// Trava envenenada.
    pub fn source(&self, id: DocumentId) -> Result<Option<Source>, IpcError> {
        Ok(self.lock()?.get(&id).map(|registered| match &registered.entry {
            Entry::Open(document) => document.source.clone(),
            Entry::Waiting(path) => Source::File(path.clone()),
        }))
    }

    /// O nome do documento `id`, sem ler o que espera; `None` se ele não está aqui.
    ///
    /// # Errors
    ///
    /// Trava envenenada.
    pub fn name(&self, id: DocumentId) -> Result<Option<String>, IpcError> {
        Ok(self.lock()?.get(&id).map(|registered| match &registered.entry {
            Entry::Open(document) => document.name.clone(),
            Entry::Waiting(path) => display_name(path),
        }))
    }

    /// O documento `id`; o que esperava é lido agora.
    ///
    /// # Errors
    ///
    /// [`IpcErrorCode::UnknownDocument`] se ele não está aqui, ou a falha de abrir o que
    /// esperava.
    pub fn get(&self, id: DocumentId) -> Result<Arc<OpenDocument>, IpcError> {
        let entry = self.lock()?.get(&id).map(|registered| registered.entry.clone());
        match entry {
            Some(Entry::Open(document)) => Ok(document),
            Some(Entry::Waiting(path)) => self.open_waiting(id, &path),
            None => Err(not_open(id)),
        }
    }

    /// O documento `id`, se ele já foi lido; o que espera continua esperando.
    ///
    /// # Errors
    ///
    /// Trava envenenada.
    pub fn if_open(&self, id: DocumentId) -> Result<Option<Arc<OpenDocument>>, IpcError> {
        Ok(match self.lock()?.get(&id).map(|registered| &registered.entry) {
            Some(Entry::Open(document)) => Some(Arc::clone(document)),
            _ => None,
        })
    }

    /// O arquivo do documento `id`, que era o de versão `known`, é agora o de versão `current`,
    /// com o mesmo conteúdo. Se ele foi gravado daqui no meio-tempo, vale a gravação.
    ///
    /// # Errors
    ///
    /// Trava envenenada.
    pub fn recognize(&self, id: DocumentId, known: &FileVersion, current: FileVersion) -> Result<(), IpcError> {
        if let Some(Entry::Open(document)) = self.lock()?.get_mut(&id).map(|registered| &mut registered.entry)
            && document.version() == Some(known)
        {
            Arc::make_mut(document).version = Some(current);
        }
        Ok(())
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
        let mut entries = self.lock()?;
        let Some(Entry::Open(document)) = entries.get_mut(&id).map(|registered| &mut registered.entry) else {
            return Err(not_open(id));
        };
        *document = Arc::new(OpenDocument {
            id,
            name: document.name.clone(),
            source: document.source.clone(),
            opened_len: document.opened_len,
            bytes,
            version,
            index: document.index.clone(),
            checked: Arc::clone(&document.checked),
            search_budget: Arc::clone(&document.search_budget),
        });
        drop(entries);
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
        let mut entries = self.lock()?;
        let is_on_its_way = entries.get(&id).is_some_and(|registered| registered.deliveries > seen);
        Ok(!is_on_its_way && entries.remove(&id).is_some())
    }

    fn lock(&self) -> Result<MutexGuard<'_, Registry>, IpcError> {
        self.entries
            .lock()
            .map_err(|_| IpcError::internal("the document registry lock is poisoned"))
    }
}

fn not_open(id: DocumentId) -> IpcError {
    IpcError::new(IpcErrorCode::UnknownDocument, format!("document {id} is not open"))
}

/// Entrega outra vez o documento aberto que `is_wanted` reconhece.
fn deliver_open(entries: &mut Registry, is_wanted: impl Fn(&OpenDocument) -> bool) -> Option<Arc<OpenDocument>> {
    entries.values_mut().find_map(|registered| match &registered.entry {
        Entry::Open(document) if is_wanted(document) => {
            registered.deliveries += 1;
            Some(Arc::clone(document))
        }
        _ => None,
    })
}

/// O documento que espera pelo arquivo `source`, e quantas vezes ele já foi entregue.
fn find_waiting(entries: &Registry, source: &Source) -> Option<(DocumentId, u32)> {
    let Source::File(path) = source else {
        return None;
    };
    entries.iter().find_map(|(id, registered)| match &registered.entry {
        Entry::Waiting(waiting) if same_path(waiting, path) => Some((*id, registered.deliveries)),
        _ => None,
    })
}

/// Se `document` é o do arquivo `path` na versão `version`.
fn is_file(document: &OpenDocument, path: &Path, version: &FileVersion) -> bool {
    match (&document.source, &document.version) {
        (Source::File(open_path), Some(open_version)) => open_version.is_same(open_path, version, path),
        _ => false,
    }
}

/// Abre o arquivo e vê em que versão ele está, recusando o maior que [`MAX_DOCUMENT_BYTES`].
fn open_version(path: &Path) -> Result<(File, FileVersion), IpcError> {
    let read = || {
        let file = File::open(path)?;
        let version = FileVersion::of(&file)?;
        Ok((file, version))
    };
    let (file, version) = read().map_err(|error| IpcError::reading(path, &error))?;
    if version.size > MAX_DOCUMENT_BYTES {
        return Err(too_large());
    }
    Ok((file, version))
}

fn read_document(id: DocumentId, path: &Path, file: File, version: FileVersion) -> Result<OpenDocument, IpcError> {
    let bytes = read_capped(file, path, version.size)?;
    Ok(OpenDocument {
        id,
        name: display_name(path),
        source: Source::File(path.to_path_buf()),
        opened_len: bytes.len(),
        bytes: Arc::new(bytes),
        version: Some(version),
        index: OnceLock::new(),
        checked: Arc::default(),
        search_budget: Arc::default(),
    })
}

/// O documento, se os bytes dele são de um PDF.
fn checked(document: OpenDocument) -> Result<OpenDocument, IpcError> {
    if looks_like_pdf(&document.bytes) {
        Ok(document)
    } else {
        Err(IpcError::new(IpcErrorCode::NotAPdf, "the file has no PDF header"))
    }
}

/// O nome com que o arquivo `path` é exibido.
pub fn display_name(path: &Path) -> String {
    path.file_name().map_or_else(
        || path.display().to_string(),
        |name| name.to_string_lossy().into_owned(),
    )
}

fn too_large() -> IpcError {
    IpcError::new(
        IpcErrorCode::DocumentTooLarge,
        format!("the file exceeds {MAX_DOCUMENT_BYTES} bytes"),
    )
}

/// Os bytes e a versão do arquivo em `path`, sem abri-lo como documento.
///
/// # Errors
///
/// Arquivo que não se lê ou maior que [`MAX_DOCUMENT_BYTES`].
pub fn read_file(path: &Path) -> Result<(Vec<u8>, FileVersion), IpcError> {
    let (file, version) = open_version(path)?;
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
        return Err(too_large());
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

    use super::{Documents, MAX_RANGE_BYTES, Source, TAIL_BYTES, byte_count, fits_ranges};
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
    fn a_range_is_the_loaded_document_whatever_happens_to_the_file() -> TestResult {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("processo.pdf");
        fs::write(&path, b"%PDF-1.7 corpo")?;
        let documents = Documents::default();
        let id = documents.open_file(documents.reserve(), &path)?.id;

        fs::write(&path, b"%PDF-1.7 de outro programa")?;
        assert_eq!(documents.get(id)?.range(9, 14)?, b"corpo");
        fs::remove_file(&path)?;
        assert_eq!(documents.get(id)?.range(0, 14)?, b"%PDF-1.7 corpo");
        documents.replace_content(id, b"%PDF-1.7 corpo e o que se salvou".to_vec(), None)?;
        assert_eq!(documents.get(id)?.range(9, 14)?, b"corpo");
        Ok(())
    }

    #[test]
    fn a_range_outside_the_document_or_too_long_is_refused() -> TestResult {
        let documents = Documents::default();
        let largest = usize::try_from(MAX_RANGE_BYTES)?;
        let mut bytes = b"%PDF-1.7".to_vec();
        bytes.resize(largest + 2, b' ');
        let document = documents.open_attachment("a.pdf".to_owned(), 0, AttachmentId::new(0), bytes)?;

        assert_eq!(document.range(1, 1 + MAX_RANGE_BYTES)?.len(), largest);
        assert!(document.range(4, 4)?.is_empty());
        let end = document.size();
        for (begin, end) in [
            (0, end),
            (end - 1, end + 1),
            (5, 4),
            (u64::MAX, u64::MAX),
            (1, u64::MAX),
        ] {
            assert_matches!(document.range(begin, end), Err(error) if error.code == IpcErrorCode::Internal, "{begin} a {end}");
        }
        Ok(())
    }

    #[test]
    fn only_a_large_pdf_that_kept_its_end_is_read_in_ranges() {
        let whole = b"%PDF-1.7 corpo startxref 9 %%EOF";
        let length = byte_count(whole);
        assert!(fits_ranges(whole, length - 1));
        assert!(!fits_ranges(whole, length), "o que cabe numa travessia vai inteiro");
        assert!(
            !fits_ranges(b"%PDF-1.7 corpo cortado", 5),
            "sem o fim, o pdf.js precisa de tudo"
        );

        let mut buried = b"%PDF-1.7 startxref 9 %%EOF".to_vec();
        buried.resize(buried.len() + TAIL_BYTES, b' ');
        assert!(
            !fits_ranges(&buried, 5),
            "o fim de outra versão, no meio do arquivo, não conta"
        );
        assert!(!fits_ranges(b"", 0));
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
        assert_eq!(documents.ids()?, [slow, fast]);
        Ok(())
    }

    #[test]
    fn a_waiting_file_is_read_only_when_someone_asks_for_it() -> TestResult {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("contrato.pdf");
        let documents = Documents::default();
        let id = documents.postpone(path.clone())?;
        assert_eq!(documents.source(id)?, Some(Source::File(path.clone())));
        assert_matches!(documents.get(id), Err(error) if error.code == IpcErrorCode::FileNotFound);

        // A unidade voltou.
        fs::write(&path, b"%PDF-1.7")?;
        assert_eq!(documents.get(id)?.name, "contrato.pdf");
        let again = documents.open_file(documents.reserve(), &path)?;
        assert_eq!(again.id, id, "o arquivo já tem a aba dele");
        assert!(documents.close(id, 1)?);
        assert_matches!(documents.get(id), Err(error) if error.code == IpcErrorCode::UnknownDocument);
        Ok(())
    }

    #[test]
    fn asking_for_the_waiting_file_leads_to_its_tab() -> TestResult {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("contrato.pdf");
        fs::write(&path, b"%PDF-1.7")?;
        let documents = Documents::default();
        let id = documents.postpone(path.clone())?;
        assert_eq!(documents.deliver(&[id])?.len(), 1);
        assert_eq!(documents.open_file(documents.reserve(), &path)?.id, id);
        assert_eq!(documents.ids()?, [id]);
        assert!(!documents.close(id, 1)?, "a página ainda não recebeu a segunda entrega");
        assert!(documents.close(id, 2)?);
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
    fn a_waiting_file_takes_room_only_when_it_is_read() -> TestResult {
        let dir = tempfile::tempdir()?;
        let documents = Documents {
            max_open_bytes: 10,
            ..Documents::default()
        };
        let [open, waiting] = ["um.pdf", "dois.pdf"].map(|name| dir.path().join(name));
        fs::write(&open, b"%PDF-1.7")?;
        fs::write(&waiting, b"%PDF-1.7")?;
        let id = documents.postpone(waiting.clone())?;
        let first = documents.open_file(documents.reserve(), &open)?;
        assert_matches!(documents.get(id), Err(error) if error.code == IpcErrorCode::TooMuchOpen);

        assert!(documents.close(first.id, 1)?);
        assert_eq!(documents.get(id)?.source, Source::File(waiting));
        assert_eq!(documents.reading.load(Ordering::Relaxed), 0, "todo lugar foi devolvido");
        Ok(())
    }

    #[test]
    fn the_files_of_the_page_are_known_by_path() -> TestResult {
        let dir = tempfile::tempdir()?;
        let documents = Documents::default();
        let [open, waiting, other] = ["um.pdf", "dois.pdf", "tres.pdf"].map(|name| dir.path().join(name));
        for path in [&open, &waiting, &other] {
            fs::write(path, b"%PDF-1.7")?;
        }
        documents.open_file(documents.reserve(), &open)?;
        documents.postpone(waiting.clone())?;
        assert!(documents.has_file(&open)?);
        assert!(documents.has_file(&waiting)?);
        assert!(!documents.has_file(&other)?);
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
