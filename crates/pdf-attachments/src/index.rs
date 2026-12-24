//! O índice dos anexos de um PDF: aberto uma vez, consultado e extraído quantas vezes for
//! preciso.
//!
//! O índice guarda onde está o conteúdo de cada anexo, e não o conteúdo: o visualizador já
//! tem os bytes do PDF para desenhar as páginas, e os devolve na hora de extrair.

use std::collections::{HashMap, HashSet};
use std::fmt;
use std::sync::Arc;

use lopdf::ObjectId;
use md5::{Digest as _, Md5};

use crate::budget::Budget;
use crate::collect::{Found, survey};
use crate::date::PdfDate;
use crate::decode::{DecodeError, Decoded, EncodedFile};
use crate::error::{ExtractError, OpenError};
use crate::file_name::{FALLBACK_STEM, SafeFileName, safe_file_name};
use crate::filespec;
use crate::kind::{self, FileKind, OpenVerdict};
use crate::load::{Loaded, Scope, load, load_scanning};
use crate::pdf::Content;
use crate::portfolio::{self, Portfolio};
use crate::reader::Reader;

/// Quanto o índice pode copiar do PDF, além do tamanho do próprio arquivo.
///
/// Só os textos se copiam, e um arquivo comum os tem uma vez cada. A folga é para os que se
/// repetem: numa lista com o máximo de itens, ainda dá mais de 1 KB para cada um.
pub const INDEX_SLACK_BYTES: usize = 16 * 1024 * 1024;

/// O teto de itens listados, entre anexos e citações que não rendem um. Um PDF real tem
/// dezenas; o teto existe para o PDF montado com milhões de especificações vazias, cuja
/// lista travaria a interface.
const MAX_ATTACHMENTS: usize = 10_000;

/// A identidade de um anexo dentro do seu índice: a posição dele na lista.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct AttachmentId(u32);

impl AttachmentId {
    /// O id de número `raw`, como o app o recebe de volta da interface.
    #[must_use]
    pub const fn new(raw: u32) -> Self {
        Self(raw)
    }

    /// O número do id.
    #[must_use]
    pub const fn get(self) -> u32 {
        self.0
    }
}

impl fmt::Display for AttachmentId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.fmt(f)
    }
}

/// Onde o PDF prende o anexo.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Origin {
    /// Ao documento: a árvore de anexos ou os arquivos associados do catálogo.
    Document,
    /// A uma página (numerada a partir de 1): uma anotação de anexo ou os arquivos
    /// associados da página.
    Page {
        /// O número da página.
        number: u32,
    },
}

/// Um anexo legível do PDF.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Attachment {
    /// A identidade do anexo neste índice.
    pub id: AttachmentId,
    /// O nome para exibir, já limpo; o que vai ao disco é o de [`Self::file_name`].
    pub name: String,
    /// A descrição do autor, quando há.
    pub description: Option<String>,
    /// O MIME declarado no stream (`/Subtype`), quando há.
    pub mime_type: Option<String>,
    /// O tamanho que o PDF declara (`/Params /Size`) — declarado, não medido.
    pub declared_size: Option<u64>,
    /// A data de criação do arquivo, quando declarada.
    pub created: Option<PdfDate>,
    /// A data de modificação do arquivo, quando declarada.
    pub modified: Option<PdfDate>,
    /// Se o PDF declara o MD5 do arquivo, que [`AttachmentIndex::extract`] confere.
    pub has_checksum: bool,
    /// A relação do arquivo associado com o documento (`/AFRelationship`: `Source`,
    /// `Data`, `Alternative`…), nos PDFs que a declaram.
    pub relationship: Option<String>,
    /// Onde o anexo está preso.
    pub origin: Origin,
    /// O caminho da pasta do portfólio em que o anexo está; vazio na raiz, e em todo PDF que
    /// não é um portfólio com pastas.
    pub folder: Vec<String>,
}

impl Attachment {
    /// O nome com que o anexo é gravado — e o que os vereditos avaliam.
    #[must_use]
    pub fn file_name(&self) -> SafeFileName {
        safe_file_name(&self.name)
    }

    /// Como o visualizador apresenta o anexo — régua em [`crate::kind::classify`].
    #[must_use]
    pub fn kind(&self) -> FileKind {
        kind::classify(&self.file_name(), self.mime_type.as_deref())
    }

    /// Se o anexo pode ser entregue ao programa padrão — régua em
    /// [`crate::kind::open_verdict`].
    #[must_use]
    pub fn open_verdict(&self) -> OpenVerdict {
        kind::open_verdict(&self.file_name())
    }
}

/// Uma especificação de arquivo que o PDF cita e que não rende anexo legível.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Unreadable {
    /// O nome citado, quando a especificação tem um.
    pub name: Option<String>,
    /// Onde a especificação está presa.
    pub origin: Origin,
    /// Por que não rende anexo.
    pub reason: UnreadableReason,
}

/// Por que uma especificação de arquivo não rende anexo.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum UnreadableReason {
    /// O arquivo não está dentro do PDF: a especificação só cita um caminho externo.
    NotEmbedded,
    /// A especificação diz que o arquivo está dentro do PDF, mas o stream falta ou não é
    /// um stream.
    MissingStream,
}

/// Os limites de uma extração.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ExtractLimits {
    /// O máximo de bytes que o anexo pode ter depois de descomprimido.
    pub max_bytes: u64,
}

impl Default for ExtractLimits {
    /// 512 MiB: acima disso o arquivo nem caberia, com folga, na memória de uma prévia, e
    /// um anexo legítimo desse tamanho é raro o bastante para o erro ser o certo.
    fn default() -> Self {
        Self {
            max_bytes: 512 * 1024 * 1024,
        }
    }
}

/// O que a extração conferiu dos bytes contra o que o PDF declara.
///
/// Nenhum destes vereditos fala de segurança ou de origem: quem monta o PDF escreve o
/// arquivo **e** os valores contra os quais ele é conferido.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Integrity {
    /// O MD5 dos bytes é o declarado.
    ChecksumMatches,
    /// O PDF não declara MD5, e o tamanho dos bytes é o declarado.
    SizeMatches,
    /// O PDF não declara nada com que conferir os bytes.
    NotDeclared,
    /// O tamanho declarado não é o dos bytes extraídos.
    SizeMismatch {
        /// O tamanho que o PDF declara.
        declared: u64,
        /// O tamanho dos bytes extraídos.
        actual: u64,
    },
    /// O MD5 declarado não é o dos bytes extraídos.
    ChecksumMismatch,
    /// O conteúdo está danificado dentro do PDF: os bytes são só o que se recuperou dele.
    Damaged,
}

impl Integrity {
    /// Se há motivo para avisar quem vai usar o arquivo: ele está danificado, ou não é o que
    /// o PDF declara.
    #[must_use]
    pub const fn is_suspect(self) -> bool {
        match self {
            Self::ChecksumMatches | Self::SizeMatches | Self::NotDeclared => false,
            Self::SizeMismatch { .. } | Self::ChecksumMismatch | Self::Damaged => true,
        }
    }
}

/// Os bytes de um anexo e o veredito da conferência deles.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Extracted {
    /// O conteúdo do arquivo, descomprimido.
    pub bytes: Vec<u8>,
    /// O que a conferência contra os metadados do PDF concluiu.
    pub integrity: Integrity,
}

/// Como o documento pede para os anexos serem apresentados.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Presentation {
    /// Se o PDF é um portfólio: uma capa, e os arquivos como conteúdo de fato.
    pub is_portfolio: bool,
    /// Se o painel de anexos deve abrir junto com o documento.
    pub opens_panel: bool,
    /// O anexo que o portfólio mostra primeiro, quando ele diz qual.
    pub initial: Option<AttachmentId>,
}

struct Entry {
    attachment: Attachment,
    /// O conteúdo, partilhado entre os anexos que são o mesmo stream com nomes diferentes.
    file: Arc<EncodedFile>,
    checksum: Option<[u8; 16]>,
}

/// Os anexos de um PDF.
pub struct AttachmentIndex {
    entries: Vec<Entry>,
    unreadable: Vec<Unreadable>,
    is_incomplete: bool,
    presentation: Presentation,
}

impl fmt::Debug for AttachmentIndex {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("AttachmentIndex")
            .field("attachments", &self.entries.len())
            .field("unreadable", &self.unreadable.len())
            .field("is_incomplete", &self.is_incomplete)
            .finish_non_exhaustive()
    }
}

impl AttachmentIndex {
    /// Lê os anexos do PDF em `bytes`, decifrando-o com `password` se ele for protegido.
    ///
    /// PDF cifrado com senha de usuário vazia — o caso comum dos PDFs "protegidos contra
    /// cópia" — abre sem senha, como em qualquer leitor.
    ///
    /// Se o que a tabela de referências do arquivo aponta não confere, ele é relido por
    /// varredura, e vale a leitura que achar mais. O que nem assim se lê fica dito em
    /// [`Self::is_incomplete`].
    ///
    /// A memória e o tempo da leitura são limitados pelo tamanho do arquivo. O PDF que pede
    /// mais que isso rende o índice do que se leu até ali, também dito incompleto — e vazio,
    /// se nada se leu.
    ///
    /// # Errors
    ///
    /// [`OpenError::PasswordRequired`] se o PDF pede senha e nenhuma foi dada,
    /// [`OpenError::WrongPassword`] se a dada não serve, [`OpenError::UnsupportedEncryption`]
    /// se a proteção não é das que o leitor desfaz, e [`OpenError::Malformed`] ou
    /// [`OpenError::MissingCatalog`] se o arquivo não for um PDF legível.
    pub fn open(bytes: &[u8], password: Option<&str>) -> Result<Self, OpenError> {
        let budget = Budget::for_file(bytes.len());
        let loaded = match load(bytes, password, Scope::Attachments, &budget) {
            Err(OpenError::TooCostly) => return Ok(Self::unread()),
            loaded => loaded?,
        };
        let was_scanned = loaded.was_scanned;
        // Num arquivo danificado, o que falta tanto pode ter sido apagado como se ter perdido.
        let is_damaged = was_scanned || loaded.has_losses;
        let copies = bytes.len().saturating_add(INDEX_SLACK_BYTES);
        let (mut first, is_suspect) = Self::from_document(loaded, copies);
        first.is_incomplete |= budget.was_exceeded() || (is_damaged && is_suspect);
        if was_scanned || !is_suspect || budget.is_exhausted() {
            return Ok(first);
        }
        let Ok(loaded) = load_scanning(bytes, password, Scope::Attachments, &budget) else {
            return Ok(first);
        };
        let (mut second, is_suspect) = Self::from_document(loaded, copies);
        second.is_incomplete |= budget.was_exceeded() || (is_damaged && is_suspect);
        Ok(if second.found_more_than(&first) { second } else { first })
    }

    /// O índice do documento de que nada se leu: pode haver anexos, e não se sabe quais.
    fn unread() -> Self {
        Self {
            entries: Vec::new(),
            unreadable: Vec::new(),
            is_incomplete: true,
            presentation: Presentation::default(),
        }
    }

    /// Se esta leitura do mesmo arquivo achou mais que `other`: mais anexos ou, com os
    /// mesmos, menos lacunas.
    fn found_more_than(&self, other: &Self) -> bool {
        let score = |index: &Self| (index.entries.len(), !index.is_incomplete);
        score(self) > score(other)
    }

    /// O índice do documento, e se ele tem referências que não levam aonde deviam. Copia dele
    /// no máximo `copies` bytes de texto.
    fn from_document(loaded: Loaded, copies: usize) -> (Self, bool) {
        let has_losses = loaded.has_losses;
        let document = &loaded.document;
        let survey = survey(document);
        let reader = Reader::new(document, copies);
        let mut builder = Builder {
            portfolio: Portfolio::read(&reader),
            reader,
            contents: loaded.contents,
            files: HashMap::new(),
            seen: HashSet::new(),
            seen_unreadable: HashSet::new(),
            index: Self {
                entries: Vec::new(),
                unreadable: Vec::new(),
                is_incomplete: survey.incomplete || has_losses,
                presentation: Presentation::default(),
            },
            is_suspect: survey.suspect || has_losses,
        };
        for found in &survey.found {
            let listed = builder.index.entries.len() + builder.index.unreadable.len();
            // O primeiro item entra sempre: uma lista vazia diria que o PDF não tem anexos.
            if listed >= MAX_ATTACHMENTS || (listed > 0 && builder.reader.is_exhausted()) {
                builder.index.is_incomplete = true;
                break;
            }
            builder.add(found);
        }
        builder.index.presentation.is_portfolio = builder.portfolio.is_declared;
        builder.index.presentation.opens_panel = builder.portfolio.opens_panel;
        (builder.index, builder.is_suspect)
    }

    /// Os anexos legíveis, na ordem em que um leitor os mostra: os do documento, depois os
    /// das páginas.
    #[must_use]
    pub fn attachments(&self) -> impl ExactSizeIterator<Item = &Attachment> {
        self.entries.iter().map(|entry| &entry.attachment)
    }

    /// O anexo `id`, se for deste índice.
    #[must_use]
    pub fn get(&self, id: AttachmentId) -> Option<&Attachment> {
        self.entry(id).map(|entry| &entry.attachment)
    }

    /// As especificações citadas que não rendem anexo — arquivo externo ou quebrado.
    #[must_use]
    pub fn unreadable(&self) -> &[Unreadable] {
        &self.unreadable
    }

    /// Se uma parte da lista de anexos do PDF não pôde ser lida: pode haver anexo que
    /// [`Self::attachments`] não tem, e uma lista vazia não quer dizer que não há nenhum.
    #[must_use]
    pub const fn is_incomplete(&self) -> bool {
        self.is_incomplete
    }

    /// Como o documento pede para os anexos serem apresentados.
    #[must_use]
    pub const fn presentation(&self) -> Presentation {
        self.presentation
    }

    /// Os bytes do anexo `id`, descomprimidos e conferidos contra o tamanho e o MD5 que o
    /// PDF declara. `source` são os bytes do PDF com que o índice foi aberto, ou outros que
    /// comecem por eles.
    ///
    /// A conferência que falha **não** é erro: o arquivo pode ainda ser útil, e quem decide
    /// o que fazer com ele é quem o mostra. O veredito vai em [`Extracted::integrity`].
    ///
    /// # Errors
    ///
    /// [`ExtractError::UnknownAttachment`] para id de outro índice, [`ExtractError::TooLarge`]
    /// quando o conteúdo passa de `limits` — o tamanho declarado não conta, porque não prova
    /// nada —, e [`ExtractError::Decode`] para stream de que nada se decodifica.
    pub fn extract(&self, source: &[u8], id: AttachmentId, limits: ExtractLimits) -> Result<Extracted, ExtractError> {
        let entry = self.entry(id).ok_or(ExtractError::UnknownAttachment(id))?;
        let max_output = usize::try_from(limits.max_bytes).unwrap_or(usize::MAX);
        let decoded = entry.file.decode(source, max_output).map_err(|error| match error {
            DecodeError::TooLarge => ExtractError::TooLarge {
                limit: limits.max_bytes,
            },
            DecodeError::Invalid(source) => ExtractError::Decode(source),
        })?;
        Ok(Extracted {
            integrity: entry.verify(&decoded),
            bytes: decoded.bytes,
        })
    }

    fn entry(&self, id: AttachmentId) -> Option<&Entry> {
        self.entries.get(usize::try_from(id.0).ok()?)
    }
}

/// A montagem do índice, citação por citação.
struct Builder<'a> {
    reader: Reader<'a>,
    contents: HashMap<ObjectId, Content>,
    portfolio: Portfolio,
    files: HashMap<ObjectId, Arc<EncodedFile>>,
    /// Os anexos já listados: o mesmo stream com o mesmo nome é o mesmo arquivo citado por
    /// outro caminho; com outro nome, é outro arquivo com o mesmo conteúdo.
    seen: HashSet<(ObjectId, Option<String>)>,
    seen_unreadable: HashSet<Unreadable>,
    index: AttachmentIndex,
    is_suspect: bool,
}

impl<'a> Builder<'a> {
    fn add(&mut self, found: &Found<'a>) {
        let (stream_id, stream) = match filespec::embedded_stream(self.reader.document, found.filespec) {
            Ok(embedded) => embedded,
            Err(reason) => {
                self.is_suspect |= reason == UnreadableReason::MissingStream;
                self.add_unreadable(found, reason);
                return;
            }
        };
        let tree_key = self.tree_key(found);
        let (folder, key) = match &tree_key {
            Some(key) => self.portfolio.split_key(key),
            None => (&[][..], ""),
        };
        // O número da pasta que abre a chave não é parte do nome.
        let name = filespec::name_of(&self.reader, found.filespec)
            .filter(|name| tree_key.as_ref() != Some(name))
            .or_else(|| (!key.is_empty()).then(|| key.to_owned()));
        let is_known_file = self.files.contains_key(&stream_id);
        if (name.is_none() && is_known_file) || !self.seen.insert((stream_id, name.clone())) {
            return;
        }
        self.reader.charge(portfolio::path_bytes(folder));
        let folder = folder.to_vec();
        let id = AttachmentId(u32::try_from(self.index.entries.len()).unwrap_or(u32::MAX));
        let is_initial = tree_key.is_some() && tree_key == self.portfolio.initial_key;
        if is_initial && self.index.presentation.initial.is_none() {
            self.index.presentation.initial = Some(id);
        }
        let details = filespec::details(&self.reader, found, stream);
        if let Some(content) = self.contents.remove(&stream_id) {
            let file = EncodedFile::new(&self.reader, stream, content);
            self.files.insert(stream_id, Arc::new(file));
        }
        let Some(file) = self.files.get(&stream_id) else { return };
        self.index.entries.push(Entry {
            attachment: Attachment {
                id,
                name: name.unwrap_or_else(|| format!("{FALLBACK_STEM} {}", id.0 + 1)),
                description: details.description,
                mime_type: details.mime_type,
                declared_size: details.declared_size,
                created: details.created,
                modified: details.modified,
                has_checksum: details.checksum.is_some(),
                relationship: details.relationship,
                origin: found.origin,
                folder,
            },
            file: Arc::clone(file),
            checksum: details.checksum,
        });
    }

    fn add_unreadable(&mut self, found: &Found<'a>, reason: UnreadableReason) {
        let item = Unreadable {
            name: filespec::name_of(&self.reader, found.filespec).or_else(|| self.tree_key(found)),
            origin: found.origin,
            reason,
        };
        // A mesma citação externa por dois caminhos é uma só.
        if self.seen_unreadable.insert(item.clone()) {
            self.index.unreadable.push(item);
        }
    }

    fn tree_key(&self, found: &Found<'a>) -> Option<String> {
        self.reader.text(found.tree_key?)
    }
}

impl Entry {
    /// O MD5 decide quando há um: ele cobre todos os bytes, e um tamanho declarado errado ao
    /// lado de um MD5 certo é só um campo mal preenchido.
    fn verify(&self, decoded: &Decoded) -> Integrity {
        let actual = u64::try_from(decoded.bytes.len()).unwrap_or(u64::MAX);
        let matches = self
            .checksum
            .map(|expected| Md5::digest(&decoded.bytes).as_slice() == expected);
        match (matches, self.attachment.declared_size) {
            (Some(true), _) => Integrity::ChecksumMatches,
            _ if decoded.damaged => Integrity::Damaged,
            (_, Some(declared)) if declared != actual => Integrity::SizeMismatch { declared, actual },
            (Some(false), _) => Integrity::ChecksumMismatch,
            (None, Some(_)) => Integrity::SizeMatches,
            (None, None) => Integrity::NotDeclared,
        }
    }
}
