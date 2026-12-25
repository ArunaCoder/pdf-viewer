//! A forma do fio: o que os comandos devolvem ao webview.
//!
//! O webview espelha estes tipos à mão em `src/ipc.ts`, e quem trava o espelho é o teste de
//! cada um contra o JSON **literal** — um `rename_all` trocado compila, passa no clippy e
//! quebraria a tela em runtime sem ele.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use office_preview::{
    Align, Block, Cell, Footnote, FootnoteKind, Format, Image, Inline, Marker, MarkerGap, Marks, Notes, Omission,
    PageRegion, PageScope, Paragraph, Preview, Role, Row, Table,
};
use pdf_attachments::kind::{FileKind, OpenVerdict, Risk};
use pdf_attachments::{Attachment, AttachmentId, AttachmentIndex, Integrity, Origin, Unreadable, UnreadableReason};
use serde::Serialize;

use crate::assembly::FileId;
use crate::bookmarks::BookmarkList;
use crate::documents::{DocumentId, Entry, MAX_RANGE_BYTES, OpenDocument, Source, display_name};
use crate::error::IpcError;
use crate::reading::ReadingView;
use crate::recent::{RecentId, RecentItem};
use crate::saved_places::PlaceId;
use crate::session::Tabs;
use crate::settings::Settings;

/// Um documento aberto, como a aba o mostra.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentInfo {
    pub id: DocumentId,
    pub name: String,
    /// O tamanho em bytes; `None` enquanto o arquivo não foi lido.
    pub size: Option<u64>,
    /// O caminho em disco, para exibir; `None` no documento que veio de um anexo.
    pub path: Option<String>,
    /// O documento de onde o anexo saiu.
    pub parent_id: Option<DocumentId>,
    /// Como ele foi deixado da última vez, se há o que retomar.
    pub view: Option<ReadingView>,
}

impl From<&OpenDocument> for DocumentInfo {
    fn from(document: &OpenDocument) -> Self {
        let (path, parent_id) = match &document.source {
            Source::File(path) => (Some(path.display().to_string()), None),
            Source::Attachment { parent, .. } => (None, Some(*parent)),
        };
        Self {
            id: document.id,
            name: document.name.clone(),
            size: Some(document.size()),
            path,
            parent_id,
            view: None,
        }
    }
}

impl From<(DocumentId, Entry)> for DocumentInfo {
    fn from((id, entry): (DocumentId, Entry)) -> Self {
        match entry {
            Entry::Open(document) => Self::from(document.as_ref()),
            Entry::Waiting(path) => Self {
                id,
                name: display_name(&path),
                size: None,
                path: Some(path.display().to_string()),
                parent_id: None,
                view: None,
            },
        }
    }
}

/// O documento que a página lê por faixas, em vez de receber inteiro.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RangedDocument {
    /// O tamanho em bytes.
    pub size: u64,
    /// O máximo que se pede de uma vez.
    pub max_range: u64,
}

impl From<&OpenDocument> for RangedDocument {
    fn from(document: &OpenDocument) -> Self {
        Self {
            size: document.size(),
            max_range: MAX_RANGE_BYTES,
        }
    }
}

/// Um arquivo que não abriu, com o motivo.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct OpenFailure {
    pub name: String,
    pub error: IpcError,
}

/// O desfecho de abrir arquivos por fora do webview, no evento que o entrega.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct OpenOutcome {
    pub opened: Vec<DocumentInfo>,
    pub failed: Vec<OpenFailure>,
    /// Se outro arquivo do mesmo pedido é o que deve ficar à frente.
    pub background: bool,
}

/// O que a página que acabou de subir precisa mostrar.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Session {
    /// Os documentos abertos, na ordem em que foram pedidos.
    pub documents: Vec<DocumentInfo>,
    pub failed: Vec<OpenFailure>,
    /// Os nomes dos arquivos que ainda estão abrindo.
    pub opening: Vec<String>,
    /// As preferências como estão agora; as que a página recebeu ao nascer podem ser de antes
    /// de uma recarga.
    pub settings: Settings,
    /// As abas: as de antes da recarga ou, na partida, as da última vez.
    pub tabs: Tabs,
    /// Quantas abas ficaram de uma sessão que não terminou bem, para oferecer.
    pub interrupted: usize,
    /// Se este app tem como se atualizar; sem isso a página não mostra a opção.
    pub updates: bool,
}

/// As abas que a pessoa aceitou reabrir.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Reopened {
    pub documents: Vec<DocumentInfo>,
    pub active: Option<DocumentId>,
}

/// Como está no disco o arquivo de um documento aberto.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum FileOnDisk {
    /// Ele guarda o que o documento mostra.
    Same,
    /// Outro programa o gravou. `version` só serve para comparar uma mudança com outra.
    Changed { version: String },
    /// Ele sumiu, ou a unidade não responde.
    Away,
}

/// O desfecho de reabrir a última aba fechada.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum ReopenedTab {
    /// Ela voltou; `place` é o lugar que tinha na faixa.
    Opened { document: DocumentInfo, place: usize },
    /// O documento dela não abre mais.
    Failed(OpenFailure),
    /// Não há aba fechada de que o app se lembre.
    Nothing,
}

/// Os marcadores que a pessoa pôs num documento.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DocumentBookmarks {
    pub bookmarks: BookmarkList,
    /// Se eles ficam guardados; se não, duram o que a aba durar.
    pub kept: bool,
}

/// Onde o anexo está preso.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum OriginDto {
    Document,
    Page { number: u32 },
}

impl From<Origin> for OriginDto {
    fn from(origin: Origin) -> Self {
        match origin {
            Origin::Document => Self::Document,
            Origin::Page { number } => Self::Page { number },
        }
    }
}

/// Como o painel apresenta o anexo.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum KindDto {
    Pdf,
    Image,
    Text,
    Document,
    Other,
}

impl From<FileKind> for KindDto {
    fn from(kind: FileKind) -> Self {
        match kind {
            FileKind::Pdf => Self::Pdf,
            FileKind::Image(_) => Self::Image,
            FileKind::Text => Self::Text,
            FileKind::Document => Self::Document,
            FileKind::Other => Self::Other,
        }
    }
}

/// O que acontece ao abrir o anexo com o programa padrão. A régua é do núcleo: o webview a
/// mostra — desabilita o botão, pergunta antes — e o comando de abrir a aplica de novo.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(tag = "verdict", rename_all = "snake_case")]
pub enum OpenVerdictDto {
    Blocked,
    Confirm { risk: RiskDto },
    Free,
}

impl From<OpenVerdict> for OpenVerdictDto {
    fn from(verdict: OpenVerdict) -> Self {
        match verdict {
            OpenVerdict::Blocked => Self::Blocked,
            OpenVerdict::Confirm(risk) => Self::Confirm { risk: risk.into() },
            OpenVerdict::Free => Self::Free,
        }
    }
}

/// Por que o tipo do anexo pede confirmação.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RiskDto {
    WebPage,
    Archive,
    Office,
    WindowsFeature,
}

impl From<Risk> for RiskDto {
    fn from(risk: Risk) -> Self {
        match risk {
            Risk::WebPage => Self::WebPage,
            Risk::Archive => Self::Archive,
            Risk::Office => Self::Office,
            Risk::WindowsFeature => Self::WindowsFeature,
        }
    }
}

/// Um anexo, como o painel o lista.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentDto {
    pub id: u32,
    pub name: String,
    /// O nome com que o anexo é gravado, que é o que os vereditos avaliaram.
    pub file_name: String,
    pub description: Option<String>,
    pub mime_type: Option<String>,
    pub declared_size: Option<u64>,
    /// ISO 8601, com o fuso quando o PDF o declara.
    pub created: Option<String>,
    pub modified: Option<String>,
    pub has_checksum: bool,
    pub relationship: Option<String>,
    pub origin: OriginDto,
    /// O caminho da pasta do portfólio; vazio na raiz e em PDF comum.
    pub folder: Vec<String>,
    pub kind: KindDto,
    /// O MIME com que o webview desenha a imagem — o do formato que o núcleo reconheceu, e
    /// não o que o PDF declara; `None` no que não é imagem.
    pub image_type: Option<&'static str>,
    pub open: OpenVerdictDto,
}

impl From<&Attachment> for AttachmentDto {
    fn from(attachment: &Attachment) -> Self {
        let kind = attachment.kind();
        Self {
            id: attachment.id.get(),
            name: attachment.name.clone(),
            file_name: attachment.file_name().into(),
            description: attachment.description.clone(),
            mime_type: attachment.mime_type.clone(),
            declared_size: attachment.declared_size,
            created: attachment.created.map(|date| date.to_iso8601()),
            modified: attachment.modified.map(|date| date.to_iso8601()),
            has_checksum: attachment.has_checksum,
            relationship: attachment.relationship.clone(),
            origin: attachment.origin.into(),
            folder: attachment.folder.clone(),
            kind: kind.into(),
            image_type: match kind {
                FileKind::Image(format) => Some(format.mime()),
                _ => None,
            },
            open: attachment.open_verdict().into(),
        }
    }
}

/// Uma citação de arquivo que não rende anexo.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnreadableDto {
    pub name: Option<String>,
    pub origin: OriginDto,
    pub reason: UnreadableReasonDto,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum UnreadableReasonDto {
    NotEmbedded,
    MissingStream,
}

impl From<&Unreadable> for UnreadableDto {
    fn from(item: &Unreadable) -> Self {
        let reason = match item.reason {
            UnreadableReason::NotEmbedded => UnreadableReasonDto::NotEmbedded,
            UnreadableReason::MissingStream => UnreadableReasonDto::MissingStream,
        };
        Self {
            name: item.name.clone(),
            origin: item.origin.into(),
            reason,
        }
    }
}

/// Os anexos de um documento.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentListing {
    pub attachments: Vec<AttachmentDto>,
    pub unreadable: Vec<UnreadableDto>,
    /// Se uma parte da lista não pôde ser lida: com ele, uma lista vazia não quer dizer que
    /// o PDF não tem anexos.
    pub incomplete: bool,
    /// Se o PDF é um portfólio, cujo conteúdo de fato são os arquivos.
    pub portfolio: bool,
    /// Se o documento pede o painel de anexos aberto junto com ele.
    pub open_panel: bool,
    /// O anexo que o portfólio mostra primeiro.
    pub initial_id: Option<u32>,
}

impl From<&AttachmentIndex> for AttachmentListing {
    fn from(index: &AttachmentIndex) -> Self {
        let presentation = index.presentation();
        Self {
            attachments: index.attachments().map(AttachmentDto::from).collect(),
            unreadable: index.unreadable().iter().map(UnreadableDto::from).collect(),
            incomplete: index.is_incomplete(),
            portfolio: presentation.is_portfolio,
            open_panel: presentation.opens_panel,
            initial_id: presentation.initial.map(AttachmentId::get),
        }
    }
}

/// O veredito da conferência de um anexo.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum IntegrityDto {
    ChecksumMatches,
    SizeMatches,
    NotDeclared,
    SizeMismatch { declared: u64, actual: u64 },
    ChecksumMismatch,
    Damaged,
}

impl From<Integrity> for IntegrityDto {
    fn from(integrity: Integrity) -> Self {
        match integrity {
            Integrity::ChecksumMatches => Self::ChecksumMatches,
            Integrity::SizeMatches => Self::SizeMatches,
            Integrity::NotDeclared => Self::NotDeclared,
            Integrity::SizeMismatch { declared, actual } => Self::SizeMismatch { declared, actual },
            Integrity::ChecksumMismatch => Self::ChecksumMismatch,
            Integrity::Damaged => Self::Damaged,
        }
    }
}

/// A prévia de leitura de um documento anexado.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DocumentPreviewDto {
    pub format: FormatDto,
    pub headers: Vec<PageRegionDto>,
    pub blocks: Vec<BlockDto>,
    pub footers: Vec<PageRegionDto>,
    pub footnotes: Vec<FootnoteDto>,
    pub images: Vec<ImageDto>,
    pub notes: NotesDto,
}

impl From<Preview> for DocumentPreviewDto {
    fn from(preview: Preview) -> Self {
        Self {
            format: preview.format.into(),
            headers: preview.headers.into_iter().map(PageRegionDto::from).collect(),
            blocks: preview.blocks.into_iter().map(BlockDto::from).collect(),
            footers: preview.footers.into_iter().map(PageRegionDto::from).collect(),
            footnotes: preview.footnotes.into_iter().map(FootnoteDto::from).collect(),
            images: preview.images.into_iter().map(ImageDto::from).collect(),
            notes: preview.notes.into(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FormatDto {
    Docx,
    Odt,
}

impl From<Format> for FormatDto {
    fn from(format: Format) -> Self {
        match format {
            Format::Docx => Self::Docx,
            Format::Odt => Self::Odt,
        }
    }
}

/// Um cabeçalho ou rodapé de página.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PageRegionDto {
    pub scope: PageScopeDto,
    pub blocks: Vec<BlockDto>,
}

impl From<PageRegion> for PageRegionDto {
    fn from(region: PageRegion) -> Self {
        Self {
            scope: match region.scope {
                PageScope::All => PageScopeDto::All,
                PageScope::First => PageScopeDto::First,
                PageScope::Even => PageScopeDto::Even,
            },
            blocks: region.blocks.into_iter().map(BlockDto::from).collect(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PageScopeDto {
    All,
    First,
    Even,
}

/// Uma nota de rodapé ou de fim. Sem `label`, o número dela não é conhecido.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FootnoteDto {
    pub kind: FootnoteKindDto,
    pub label: Option<String>,
    pub blocks: Vec<BlockDto>,
}

impl From<Footnote> for FootnoteDto {
    fn from(note: Footnote) -> Self {
        Self {
            kind: match note.kind {
                FootnoteKind::Footnote => FootnoteKindDto::Footnote,
                FootnoteKind::Endnote => FootnoteKindDto::Endnote,
            },
            label: note.label,
            blocks: note.blocks.into_iter().map(BlockDto::from).collect(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FootnoteKindDto {
    Footnote,
    Endnote,
}

/// Um bloco do corpo do documento.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum BlockDto {
    Paragraph {
        role: RoleDto,
        marker: Option<MarkerDto>,
        align: AlignDto,
        inlines: Vec<InlineDto>,
    },
    Table {
        rows: Vec<RowDto>,
    },
    TextBox {
        blocks: Vec<Self>,
    },
}

impl From<Block> for BlockDto {
    fn from(block: Block) -> Self {
        match block {
            Block::Paragraph(Paragraph {
                role,
                marker,
                align,
                inlines,
            }) => Self::Paragraph {
                role: role.into(),
                marker: marker.map(MarkerDto::from),
                align: align.into(),
                inlines: inlines.into_iter().map(InlineDto::from).collect(),
            },
            Block::Table(Table { rows }) => Self::Table {
                rows: rows.into_iter().map(RowDto::from).collect(),
            },
            Block::TextBox(blocks) => Self::TextBox {
                blocks: blocks.into_iter().map(Self::from).collect(),
            },
        }
    }
}

/// O marcador de um item: o texto pronto, ou o aviso de que o número não é conhecido.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum MarkerDto {
    Label { text: String, gap: MarkerGapDto },
    Unknown,
}

impl From<Marker> for MarkerDto {
    fn from(marker: Marker) -> Self {
        match marker {
            Marker::Label { text, gap } => Self::Label {
                text,
                gap: match gap {
                    MarkerGap::Tab => MarkerGapDto::Tab,
                    MarkerGap::Space => MarkerGapDto::Space,
                    MarkerGap::None => MarkerGapDto::None,
                },
            },
            Marker::Unknown => Self::Unknown,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum MarkerGapDto {
    Tab,
    Space,
    None,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RoleDto {
    Body,
    Heading { level: u8 },
    ListItem { level: u8 },
}

impl From<Role> for RoleDto {
    fn from(role: Role) -> Self {
        match role {
            Role::Body => Self::Body,
            Role::Heading(level) => Self::Heading { level },
            Role::ListItem(level) => Self::ListItem { level },
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AlignDto {
    Start,
    Center,
    End,
    Justify,
}

impl From<Align> for AlignDto {
    fn from(align: Align) -> Self {
        match align {
            Align::Start => Self::Start,
            Align::Center => Self::Center,
            Align::End => Self::End,
            Align::Justify => Self::Justify,
        }
    }
}

/// Um pedaço de parágrafo. A imagem é citada pela posição em `images`, e a nota, pela
/// posição em `footnotes`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum InlineDto {
    Text { text: String, marks: Vec<MarkDto> },
    Break,
    Image { index: usize },
    Note { index: usize },
    PageNumber,
    PageCount,
    LinkTarget { address: String },
    Omitted { kind: OmissionDto },
}

impl From<Inline> for InlineDto {
    fn from(inline: Inline) -> Self {
        match inline {
            Inline::Text { text, marks } => Self::Text {
                text,
                marks: MarkDto::all_in(marks),
            },
            Inline::Break => Self::Break,
            Inline::Image(index) => Self::Image { index },
            Inline::Note(index) => Self::Note { index },
            Inline::PageNumber => Self::PageNumber,
            Inline::PageCount => Self::PageCount,
            Inline::LinkTarget(address) => Self::LinkTarget { address },
            Inline::Omitted(omission) => Self::Omitted { kind: omission.into() },
        }
    }
}

/// O que a prévia deixou de fora.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum OmissionDto {
    Number,
    Image,
    Drawing,
    Object,
    Equation,
    Symbol,
    Field,
    Import,
    NoteText,
    PageRegion,
    Comment,
    HiddenText,
    Styles,
}

impl From<Omission> for OmissionDto {
    fn from(omission: Omission) -> Self {
        match omission {
            Omission::Number => Self::Number,
            Omission::Image => Self::Image,
            Omission::Drawing => Self::Drawing,
            Omission::Object => Self::Object,
            Omission::Equation => Self::Equation,
            Omission::Symbol => Self::Symbol,
            Omission::Field => Self::Field,
            Omission::Import => Self::Import,
            Omission::NoteText => Self::NoteText,
            Omission::PageRegion => Self::PageRegion,
            Omission::Comment => Self::Comment,
            Omission::HiddenText => Self::HiddenText,
            Omission::Styles => Self::Styles,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum MarkDto {
    Bold,
    Italic,
    Underline,
    Strike,
    Superscript,
    Subscript,
    Caps,
    Inserted,
    Deleted,
}

impl MarkDto {
    /// As marcas do conjunto, sempre na mesma ordem.
    fn all_in(marks: Marks) -> Vec<Self> {
        [
            (Marks::BOLD, Self::Bold),
            (Marks::ITALIC, Self::Italic),
            (Marks::UNDERLINE, Self::Underline),
            (Marks::STRIKE, Self::Strike),
            (Marks::SUPERSCRIPT, Self::Superscript),
            (Marks::SUBSCRIPT, Self::Subscript),
            (Marks::CAPS, Self::Caps),
            (Marks::INSERTED, Self::Inserted),
            (Marks::DELETED, Self::Deleted),
        ]
        .into_iter()
        .filter(|(mark, _)| marks.contains(*mark))
        .map(|(_, dto)| dto)
        .collect()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RowDto {
    pub cells: Vec<CellDto>,
}

impl From<Row> for RowDto {
    fn from(row: Row) -> Self {
        Self {
            cells: row.cells.into_iter().map(CellDto::from).collect(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CellDto {
    pub col_span: u32,
    pub row_span: u32,
    pub blocks: Vec<BlockDto>,
}

impl From<Cell> for CellDto {
    fn from(cell: Cell) -> Self {
        Self {
            col_span: cell.col_span,
            row_span: cell.row_span,
            blocks: cell.blocks.into_iter().map(BlockDto::from).collect(),
        }
    }
}

/// Uma imagem: o MIME saiu da assinatura dos bytes, no núcleo, e os bytes vão em base64.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageDto {
    pub mime_type: &'static str,
    pub data: String,
}

impl From<Image> for ImageDto {
    fn from(image: Image) -> Self {
        Self {
            mime_type: image.kind.mime_type(),
            data: BASE64.encode(image.bytes),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotesDto {
    pub has_macros: bool,
    pub tracked_changes: bool,
    pub omitted: Vec<OmittedDto>,
    pub truncated: bool,
}

/// Quantas vezes uma coisa ficou de fora.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct OmittedDto {
    pub kind: OmissionDto,
    pub count: u32,
}

impl From<Notes> for NotesDto {
    fn from(notes: Notes) -> Self {
        Self {
            has_macros: notes.has_macros,
            tracked_changes: notes.tracked_changes,
            omitted: notes
                .omitted
                .into_iter()
                .map(|(omission, count)| OmittedDto {
                    kind: omission.into(),
                    count,
                })
                .collect(),
            truncated: notes.truncated,
        }
    }
}

/// Um item da lista de recentes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RecentDto {
    pub id: RecentId,
    pub name: String,
    /// A pasta onde o arquivo estava, para exibir.
    pub folder: String,
}

impl From<RecentItem> for RecentDto {
    fn from(RecentItem { id, entry }: RecentItem) -> Self {
        Self {
            id,
            name: entry.name,
            folder: entry
                .path
                .parent()
                .map(|folder| folder.display().to_string())
                .unwrap_or_default(),
        }
    }
}

/// Se o arquivo de um recente está onde estava.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RecentStateDto {
    Available,
    /// A pasta responde, e o arquivo não está mais nela.
    Missing,
    /// A unidade ou a rede está fora do ar; o arquivo pode voltar com ela.
    Unreachable,
}

/// As versões que a tela Sobre mostra.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AboutDto {
    pub version: String,
    /// A versão do `WebView2`; `None` se o sistema não a diz.
    pub webview: Option<String>,
    pub system: String,
}

/// Um documento gravado.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SavedFile {
    pub path: String,
    /// Com que mostrá-lo na pasta, aqui e nos outros que se gravam.
    pub place: PlaceId,
    /// Se é o arquivo de onde o documento veio. O texto do caminho não o diria: o mesmo
    /// arquivo se escolhe por outra unidade, por outra caixa ou por um atalho.
    pub original: bool,
}

/// O que veio do pedido de fechar a janela.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum CloseOutcome {
    Closed,
    /// Uma gravação terminou enquanto se esperava: dá para pedir de novo.
    Retry,
    /// Uma gravação terminou mal, e a janela fica para a pessoa ler o aviso dela.
    Failed,
    /// Isto ainda está sendo gravado.
    Writing {
        names: Vec<String>,
    },
}

/// Uma versão mais nova do app.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct UpdateDto {
    pub version: String,
    /// O que mudou nela, uma linha por item.
    pub notes: Vec<String>,
}

/// O que é das abas abertas quando o app fecha para se atualizar.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct TabsAfterUpdate {
    /// Quantas voltam.
    pub returning: usize,
    /// Os documentos que não voltam, na ordem da tela.
    pub lost: Vec<String>,
}

/// Um PDF que a pessoa escolheu para juntar.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChosenFile {
    pub id: FileId,
    pub name: String,
    /// Zero quando o arquivo não responde.
    pub size: u64,
}

/// Um arquivo novo que se acabou de gravar.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NewFileDto {
    pub path: String,
    pub place: PlaceId,
    /// Com que abri-lo numa aba.
    pub id: FileId,
}

/// O texto de um documento, gravado.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SavedText {
    pub path: String,
    pub place: PlaceId,
}

/// A relação dos anexos, gravada.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SavedReport {
    pub path: String,
    pub place: PlaceId,
    /// Quantos anexos estão nela.
    pub listed: usize,
    /// Os nomes do que ficou sem SHA-256.
    pub unread: Vec<String>,
    /// Se o PDF pode ter anexos que não estão nela.
    pub incomplete: bool,
}

/// Quanto da relação dos anexos de um documento já foi feito.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportProgress {
    pub document_id: DocumentId,
    pub done: usize,
    pub total: usize,
}

/// Um anexo gravado, com o que o usuário precisa saber dele.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SavedAttachment {
    pub path: String,
    pub place: PlaceId,
    /// Se o arquivo leva a marca de "veio da internet", que liga as proteções do Windows.
    pub marked: bool,
    pub integrity: IntegrityDto,
}

/// O desfecho de salvar todos os anexos.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SavedBatch {
    pub folder: String,
    /// O do primeiro que se gravou nela; `None` se nenhum foi.
    pub place: Option<PlaceId>,
    pub saved: usize,
    /// Quantos ficaram de fora por serem de um tipo que o app não abre.
    pub skipped: usize,
    /// Os nomes, na pasta, dos que saíram danificados ou diferentes do que o PDF declara.
    pub suspect: Vec<String>,
    /// Quantos dos que não abrem direto ficaram sem a marca de "veio da internet", que faria
    /// o Windows avisar.
    pub unmarked: usize,
    pub failed: Vec<OpenFailure>,
}

#[cfg(test)]
mod tests {
    use std::error::Error;
    use std::path::PathBuf;

    use office_preview::{
        Align, Block, Cell, Footnote, FootnoteKind, Format, Image, ImageType, Inline, Marker, MarkerGap, Marks, Notes,
        Omission, PageRegion, PageScope, Paragraph, Preview, Role, Row, Table,
    };
    use serde_json::{Value, json};

    use super::{
        AboutDto, AttachmentDto, AttachmentListing, ChosenFile, CloseOutcome, DocumentBookmarks, DocumentInfo,
        DocumentPreviewDto, FileOnDisk, FootnoteKindDto, IntegrityDto, KindDto, MarkDto, MarkerGapDto, NewFileDto,
        OmissionDto, OpenFailure, OpenOutcome, OpenVerdictDto, OriginDto, PageScopeDto, RangedDocument, RecentDto,
        RecentStateDto, Reopened, ReopenedTab, ReportProgress, RiskDto, SavedAttachment, SavedBatch, SavedFile,
        SavedReport, SavedText, Session, TabsAfterUpdate, UnreadableDto, UnreadableReasonDto, UpdateDto,
    };
    use crate::documents::Entry;
    use crate::error::{IpcError, IpcErrorCode};
    use crate::session::Tabs;
    use crate::settings::Settings;

    type TestResult = Result<(), Box<dyn Error>>;

    fn json(text: &str) -> Result<Value, serde_json::Error> {
        serde_json::from_str(text)
    }

    #[test]
    fn document_info_wire_form() -> TestResult {
        let info = DocumentInfo {
            id: 3,
            name: "a.pdf".to_owned(),
            size: Some(10),
            path: None,
            parent_id: Some(1),
            view: None,
        };
        assert_eq!(
            serde_json::to_value(&info)?,
            json(r#"{"id":3,"name":"a.pdf","size":10,"path":null,"parentId":1,"view":null}"#)?
        );
        Ok(())
    }

    #[test]
    fn ranged_document_wire_form() -> TestResult {
        let ranged = RangedDocument { size: 10, max_range: 4 };
        assert_eq!(serde_json::to_value(ranged)?, json(r#"{"size":10,"maxRange":4}"#)?);
        Ok(())
    }

    #[test]
    fn a_waiting_document_has_a_name_and_a_place() {
        let path = PathBuf::from("pasta/a.pdf");
        let info = DocumentInfo::from((3, Entry::Waiting(path)));
        assert_eq!((info.id, info.name.as_str(), info.size), (3, "a.pdf", None));
        assert_eq!(info.path.as_deref(), Some("pasta/a.pdf"));
    }

    #[test]
    fn document_bookmarks_wire_form() -> TestResult {
        let wire = json!({ "bookmarks": [{ "page": 2, "name": "Prazo" }], "kept": true });
        let found = DocumentBookmarks {
            bookmarks: serde_json::from_value(json!([{ "page": 2, "name": "Prazo" }]))?,
            kept: true,
        };
        assert_eq!(serde_json::to_value(found)?, wire);
        Ok(())
    }

    #[test]
    fn attachment_wire_form() -> TestResult {
        let attachment = AttachmentDto {
            id: 0,
            name: "x/y.xml".to_owned(),
            file_name: "y.xml".to_owned(),
            description: Some("d".to_owned()),
            mime_type: Some("text/xml".to_owned()),
            declared_size: Some(5),
            created: Some("2024-03-09T14:05:00-03:00".to_owned()),
            modified: None,
            has_checksum: true,
            relationship: Some("Data".to_owned()),
            origin: OriginDto::Page { number: 2 },
            folder: vec!["A".to_owned(), "B".to_owned()],
            kind: KindDto::Text,
            image_type: None,
            open: OpenVerdictDto::Free,
        };
        let expected = json(
            r#"{"id":0,"name":"x/y.xml","fileName":"y.xml","description":"d","mimeType":"text/xml","declaredSize":5,
                "created":"2024-03-09T14:05:00-03:00","modified":null,"hasChecksum":true,
                "relationship":"Data","origin":{"kind":"page","number":2},"folder":["A","B"],
                "kind":"text","imageType":null,"open":{"verdict":"free"}}"#,
        )?;
        assert_eq!(serde_json::to_value(&attachment)?, expected);
        assert_eq!(
            serde_json::to_value(OriginDto::Document)?,
            json(r#"{"kind":"document"}"#)?
        );
        assert_eq!(
            serde_json::to_value(OpenVerdictDto::Confirm { risk: RiskDto::WebPage })?,
            json(r#"{"verdict":"confirm","risk":"web_page"}"#)?
        );
        assert_eq!(
            serde_json::to_value(RiskDto::WindowsFeature)?,
            json(r#""windows_feature""#)?
        );
        assert_eq!(
            serde_json::to_value(OpenVerdictDto::Blocked)?,
            json(r#"{"verdict":"blocked"}"#)?
        );
        Ok(())
    }

    #[test]
    fn attachment_listing_wire_form() -> TestResult {
        let listing = AttachmentListing {
            attachments: Vec::new(),
            unreadable: Vec::new(),
            incomplete: true,
            portfolio: true,
            open_panel: true,
            initial_id: Some(2),
        };
        assert_eq!(
            serde_json::to_value(&listing)?,
            json(
                r#"{"attachments":[],"unreadable":[],"incomplete":true,"portfolio":true,
                    "openPanel":true,"initialId":2}"#
            )?
        );
        Ok(())
    }

    #[test]
    fn assembly_wire_forms() -> TestResult {
        let chosen = ChosenFile {
            id: 3,
            name: "a.pdf".to_owned(),
            size: 9,
        };
        assert_eq!(
            serde_json::to_value(&chosen)?,
            json(r#"{"id":3,"name":"a.pdf","size":9}"#)?
        );
        let new = NewFileDto {
            path: "C:\\a.pdf".to_owned(),
            place: 2,
            id: 4,
        };
        assert_eq!(
            serde_json::to_value(&new)?,
            json(r#"{"path":"C:\\a.pdf","place":2,"id":4}"#)?
        );
        Ok(())
    }

    #[test]
    fn saved_file_wire_form() -> TestResult {
        let saved = SavedFile {
            path: "C:\\a.pdf".to_owned(),
            place: 5,
            original: true,
        };
        assert_eq!(
            serde_json::to_value(&saved)?,
            json(r#"{"path":"C:\\a.pdf","place":5,"original":true}"#)?
        );
        let text = SavedText {
            path: "C:\\a.txt".to_owned(),
            place: 6,
        };
        assert_eq!(serde_json::to_value(&text)?, json(r#"{"path":"C:\\a.txt","place":6}"#)?);
        Ok(())
    }

    #[test]
    fn attachment_report_wire_forms() -> TestResult {
        let saved = SavedReport {
            path: "C:\\a.csv".to_owned(),
            place: 7,
            listed: 3,
            unread: vec!["x.zip".to_owned()],
            incomplete: true,
        };
        assert_eq!(
            serde_json::to_value(&saved)?,
            json(r#"{"path":"C:\\a.csv","place":7,"listed":3,"unread":["x.zip"],"incomplete":true}"#)?
        );
        let progress = ReportProgress {
            document_id: 1,
            done: 2,
            total: 3,
        };
        assert_eq!(
            serde_json::to_value(progress)?,
            json(r#"{"documentId":1,"done":2,"total":3}"#)?
        );
        Ok(())
    }

    #[test]
    fn close_outcome_wire_form() -> TestResult {
        let writing = CloseOutcome::Writing {
            names: vec!["contrato.pdf".to_owned()],
        };
        for (outcome, expected) in [
            (CloseOutcome::Closed, r#"{"state":"closed"}"#),
            (CloseOutcome::Retry, r#"{"state":"retry"}"#),
            (CloseOutcome::Failed, r#"{"state":"failed"}"#),
            (writing, r#"{"state":"writing","names":["contrato.pdf"]}"#),
        ] {
            assert_eq!(serde_json::to_value(&outcome)?, json(expected)?);
        }
        Ok(())
    }

    #[test]
    fn update_wire_form() -> TestResult {
        let update = UpdateDto {
            version: "0.2.0".to_owned(),
            notes: vec!["Novo".to_owned()],
        };
        assert_eq!(
            serde_json::to_value(&update)?,
            json(r#"{"version":"0.2.0","notes":["Novo"]}"#)?
        );
        Ok(())
    }

    #[test]
    fn tabs_after_update_wire_form() -> TestResult {
        let tabs = TabsAfterUpdate {
            returning: 2,
            lost: vec!["anexo.pdf".to_owned()],
        };
        assert_eq!(
            serde_json::to_value(&tabs)?,
            json(r#"{"returning":2,"lost":["anexo.pdf"]}"#)?
        );
        Ok(())
    }

    #[test]
    fn saved_attachments_wire_form() -> TestResult {
        let saved = SavedAttachment {
            path: "C:\\x.zip".to_owned(),
            place: 8,
            marked: false,
            integrity: IntegrityDto::Damaged,
        };
        assert_eq!(
            serde_json::to_value(&saved)?,
            json(r#"{"path":"C:\\x.zip","place":8,"marked":false,"integrity":{"status":"damaged"}}"#)?
        );
        let batch = SavedBatch {
            folder: "C:\\".to_owned(),
            place: Some(9),
            saved: 2,
            skipped: 1,
            suspect: vec!["x.zip".to_owned()],
            unmarked: 2,
            failed: Vec::new(),
        };
        assert_eq!(
            serde_json::to_value(&batch)?,
            json(
                r#"{"folder":"C:\\","place":9,"saved":2,"skipped":1,"suspect":["x.zip"],"unmarked":2,
                    "failed":[]}"#
            )?
        );
        Ok(())
    }

    #[test]
    fn unreadable_and_integrity_wire_forms() -> TestResult {
        let unreadable = UnreadableDto {
            name: None,
            origin: OriginDto::Document,
            reason: UnreadableReasonDto::NotEmbedded,
        };
        assert_eq!(
            serde_json::to_value(&unreadable)?,
            json(r#"{"name":null,"origin":{"kind":"document"},"reason":"not_embedded"}"#)?
        );
        assert_eq!(
            serde_json::to_value(IntegrityDto::NotDeclared)?,
            json(r#"{"status":"not_declared"}"#)?
        );
        assert_eq!(
            serde_json::to_value(IntegrityDto::SizeMismatch { declared: 9, actual: 5 })?,
            json(r#"{"status":"size_mismatch","declared":9,"actual":5}"#)?
        );
        Ok(())
    }

    #[test]
    fn open_failure_wire_form() -> TestResult {
        let failure = OpenFailure {
            name: "a.pdf".to_owned(),
            error: IpcError::new(IpcErrorCode::NotAPdf, "m"),
        };
        assert_eq!(
            serde_json::to_value(&failure)?,
            json(r#"{"name":"a.pdf","error":{"code":"not_a_pdf","message":"m"}}"#)?
        );
        Ok(())
    }

    fn preview_paragraph(role: Role, marker: Option<Marker>, inlines: Vec<Inline>) -> Block {
        Block::Paragraph(Paragraph {
            role,
            marker,
            align: Align::Center,
            inlines,
        })
    }

    #[test]
    fn session_and_outcome_wire_forms() -> TestResult {
        let outcome = OpenOutcome {
            background: true,
            ..OpenOutcome::default()
        };
        assert_eq!(
            serde_json::to_value(&outcome)?,
            json(r#"{"opened":[],"failed":[],"background":true}"#)?
        );
        let session = Session {
            documents: Vec::new(),
            failed: Vec::new(),
            opening: vec!["a.pdf".to_owned()],
            settings: Settings::default(),
            tabs: Tabs {
                order: vec![2, 1],
                active: Some(1),
            },
            interrupted: 3,
            updates: false,
        };
        let settings = serde_json::to_string(&session.settings)?;
        assert_eq!(
            serde_json::to_value(&session)?,
            json(&format!(
                r#"{{"documents":[],"failed":[],"opening":["a.pdf"],"settings":{settings},
                    "tabs":{{"order":[2,1],"active":1}},"interrupted":3,"updates":false}}"#
            ))?
        );
        assert_eq!(
            serde_json::to_value(Reopened::default())?,
            json(r#"{"documents":[],"active":null}"#)?
        );
        Ok(())
    }

    #[test]
    fn the_file_on_disk_wire_form() -> TestResult {
        assert_eq!(serde_json::to_value(FileOnDisk::Same)?, json(r#"{"state":"same"}"#)?);
        assert_eq!(serde_json::to_value(FileOnDisk::Away)?, json(r#"{"state":"away"}"#)?);
        let changed = FileOnDisk::Changed {
            version: "12-34".to_owned(),
        };
        assert_eq!(
            serde_json::to_value(changed)?,
            json(r#"{"state":"changed","version":"12-34"}"#)?
        );
        Ok(())
    }

    #[test]
    fn the_reopened_tab_wire_form() -> TestResult {
        let document = DocumentInfo::from((4, Entry::Waiting(PathBuf::from("a.pdf"))));
        assert_eq!(
            serde_json::to_value(ReopenedTab::Opened { document, place: 2 })?,
            json(
                r#"{"state":"opened","place":2,"document":
                    {"id":4,"name":"a.pdf","size":null,"path":"a.pdf","parentId":null,"view":null}}"#
            )?
        );
        let failed = ReopenedTab::Failed(OpenFailure {
            name: "a.pdf".to_owned(),
            error: IpcError::new(IpcErrorCode::FileNotFound, "gone"),
        });
        assert_eq!(
            serde_json::to_value(failed)?,
            json(r#"{"state":"failed","name":"a.pdf","error":{"code":"file_not_found","message":"gone"}}"#)?
        );
        assert_eq!(
            serde_json::to_value(ReopenedTab::Nothing)?,
            json(r#"{"state":"nothing"}"#)?
        );
        Ok(())
    }

    #[test]
    fn the_about_screen_wire_form() -> TestResult {
        let about = AboutDto {
            version: "0.1.0".to_owned(),
            webview: None,
            system: "Windows 11".to_owned(),
        };
        assert_eq!(
            serde_json::to_value(&about)?,
            json(r#"{"version":"0.1.0","webview":null,"system":"Windows 11"}"#)?
        );
        Ok(())
    }

    #[test]
    fn recent_wire_forms() -> TestResult {
        let recent = RecentDto {
            id: 4,
            name: "a.pdf".to_owned(),
            folder: "E:\\".to_owned(),
        };
        assert_eq!(
            serde_json::to_value(&recent)?,
            json(r#"{"id":4,"name":"a.pdf","folder":"E:\\"}"#)?
        );
        assert_eq!(
            serde_json::to_value([
                RecentStateDto::Available,
                RecentStateDto::Missing,
                RecentStateDto::Unreachable
            ])?,
            json(r#"["available","missing","unreachable"]"#)?
        );
        Ok(())
    }

    #[test]
    fn document_preview_wire_form() -> TestResult {
        let label = Marker::Label {
            text: "1.".to_owned(),
            gap: MarkerGap::Tab,
        };
        let preview = Preview {
            format: Format::Odt,
            headers: vec![PageRegion {
                scope: PageScope::First,
                blocks: vec![preview_paragraph(
                    Role::Body,
                    None,
                    vec![Inline::PageNumber, Inline::PageCount],
                )],
            }],
            blocks: vec![
                preview_paragraph(
                    Role::Heading(2),
                    Some(Marker::Unknown),
                    vec![
                        Inline::Text {
                            text: "a".to_owned(),
                            marks: Marks::ITALIC.with(Marks::BOLD, true),
                        },
                        Inline::Break,
                        Inline::Image(0),
                        Inline::Note(0),
                        Inline::LinkTarget("https://a.br".to_owned()),
                        Inline::Omitted(Omission::Equation),
                    ],
                ),
                Block::Table(Table {
                    rows: vec![Row {
                        cells: vec![Cell {
                            col_span: 2,
                            row_span: 1,
                            blocks: vec![preview_paragraph(Role::ListItem(1), Some(label), vec![])],
                        }],
                    }],
                }),
                Block::TextBox(vec![]),
            ],
            footers: vec![],
            footnotes: vec![Footnote {
                kind: FootnoteKind::Endnote,
                label: Some("i".to_owned()),
                blocks: vec![],
            }],
            images: vec![Image {
                kind: ImageType::Png,
                bytes: b"png".to_vec(),
            }],
            notes: Notes {
                has_macros: true,
                tracked_changes: true,
                omitted: [(Omission::Equation, 1), (Omission::HiddenText, 2)].into(),
                truncated: false,
            },
        };
        let expected = json(
            r#"{"format":"odt",
                "headers":[{"scope":"first","blocks":[
                    {"type":"paragraph","role":{"kind":"body"},"marker":null,"align":"center",
                     "inlines":[{"type":"page_number"},{"type":"page_count"}]}]}],
                "blocks":[
                    {"type":"paragraph","role":{"kind":"heading","level":2},"marker":{"kind":"unknown"},"align":"center",
                     "inlines":[{"type":"text","text":"a","marks":["bold","italic"]},{"type":"break"},{"type":"image","index":0},
                                {"type":"note","index":0},{"type":"link_target","address":"https://a.br"},
                                {"type":"omitted","kind":"equation"}]},
                    {"type":"table","rows":[{"cells":[{"colSpan":2,"rowSpan":1,"blocks":[
                        {"type":"paragraph","role":{"kind":"list_item","level":1},
                         "marker":{"kind":"label","text":"1.","gap":"tab"},"align":"center","inlines":[]}]}]}]},
                    {"type":"text_box","blocks":[]}],
                "footers":[],
                "footnotes":[{"kind":"endnote","label":"i","blocks":[]}],
                "images":[{"mimeType":"image/png","data":"cG5n"}],
                "notes":{"hasMacros":true,"trackedChanges":true,"truncated":false,
                         "omitted":[{"kind":"equation","count":1},{"kind":"hidden_text","count":2}]}}"#,
        )?;
        assert_eq!(serde_json::to_value(DocumentPreviewDto::from(preview))?, expected);
        assert_eq!(serde_json::to_value(KindDto::Document)?, json(r#""document""#)?);
        Ok(())
    }

    #[test]
    fn document_preview_names_on_the_wire() -> TestResult {
        let all = [
            Marks::BOLD,
            Marks::ITALIC,
            Marks::UNDERLINE,
            Marks::STRIKE,
            Marks::SUPERSCRIPT,
            Marks::SUBSCRIPT,
            Marks::CAPS,
            Marks::INSERTED,
            Marks::DELETED,
        ]
        .into_iter()
        .fold(Marks::default(), |all, mark| all.with(mark, true));
        assert_eq!(
            serde_json::to_value(MarkDto::all_in(all))?,
            json(r#"["bold","italic","underline","strike","superscript","subscript","caps","inserted","deleted"]"#)?
        );
        let omissions = [
            Omission::Number,
            Omission::Image,
            Omission::Drawing,
            Omission::Object,
            Omission::Equation,
            Omission::Symbol,
            Omission::Field,
            Omission::Import,
            Omission::NoteText,
            Omission::PageRegion,
            Omission::Comment,
            Omission::HiddenText,
            Omission::Styles,
        ]
        .map(OmissionDto::from);
        assert_eq!(
            serde_json::to_value(omissions)?,
            json(
                r#"["number","image","drawing","object","equation","symbol","field","import","note_text",
                    "page_region","comment","hidden_text","styles"]"#
            )?
        );
        let gaps = [MarkerGapDto::Tab, MarkerGapDto::Space, MarkerGapDto::None];
        assert_eq!(serde_json::to_value(gaps)?, json(r#"["tab","space","none"]"#)?);
        let scopes = [PageScopeDto::All, PageScopeDto::First, PageScopeDto::Even];
        assert_eq!(serde_json::to_value(scopes)?, json(r#"["all","first","even"]"#)?);
        assert_eq!(serde_json::to_value(FootnoteKindDto::Footnote)?, json(r#""footnote""#)?);
        Ok(())
    }
}
