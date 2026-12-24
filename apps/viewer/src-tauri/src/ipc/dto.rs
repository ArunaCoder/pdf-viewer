//! A forma do fio: o que os comandos devolvem ao webview.
//!
//! O webview espelha estes tipos à mão em `src/ipc.ts`, e quem trava o espelho é o teste de
//! cada um contra o JSON **literal** — um `rename_all` trocado compila, passa no clippy e
//! quebraria a tela em runtime sem ele.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use office_preview::{Align, Block, Cell, Format, Image, Inline, Marks, Notes, Paragraph, Preview, Role, Row, Table};
use pdf_attachments::kind::{FileKind, OpenVerdict, Risk};
use pdf_attachments::{Attachment, AttachmentId, AttachmentIndex, Integrity, Origin, Unreadable, UnreadableReason};
use serde::Serialize;

use crate::documents::{DocumentId, OpenDocument, Source};
use crate::error::IpcError;
use crate::recent::RecentId;

/// Um documento aberto, como a aba o mostra.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentInfo {
    pub id: DocumentId,
    pub name: String,
    pub size: u64,
    /// O caminho em disco, para exibir; `None` no documento que veio de um anexo.
    pub path: Option<String>,
    /// O documento de onde o anexo saiu.
    pub parent_id: Option<DocumentId>,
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
            size: document.size(),
            path,
            parent_id,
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
}

impl From<Risk> for RiskDto {
    fn from(risk: Risk) -> Self {
        match risk {
            Risk::WebPage => Self::WebPage,
            Risk::Archive => Self::Archive,
            Risk::Office => Self::Office,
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
    pub blocks: Vec<BlockDto>,
    pub images: Vec<ImageDto>,
    pub notes: NotesDto,
}

impl From<Preview> for DocumentPreviewDto {
    fn from(preview: Preview) -> Self {
        Self {
            format: preview.format.into(),
            blocks: preview.blocks.into_iter().map(BlockDto::from).collect(),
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

/// Um bloco do corpo do documento.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum BlockDto {
    Paragraph {
        role: RoleDto,
        marker: Option<String>,
        align: AlignDto,
        inlines: Vec<InlineDto>,
    },
    Table {
        rows: Vec<RowDto>,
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
                marker,
                align: align.into(),
                inlines: inlines.into_iter().map(InlineDto::from).collect(),
            },
            Block::Table(Table { rows }) => Self::Table {
                rows: rows.into_iter().map(RowDto::from).collect(),
            },
        }
    }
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

/// Um pedaço de parágrafo. A imagem é citada pela posição em `images`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum InlineDto {
    Text { text: String, marks: Vec<MarkDto> },
    Break,
    Image { index: usize },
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
}

impl MarkDto {
    /// As marcas do conjunto, sempre na mesma ordem.
    fn all_in(marks: Marks) -> Vec<Self> {
        [
            (Marks::BOLD, Self::Bold),
            (Marks::ITALIC, Self::Italic),
            (Marks::UNDERLINE, Self::Underline),
            (Marks::STRIKE, Self::Strike),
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotesDto {
    pub has_macros: bool,
    pub skipped_images: u32,
    pub skipped_objects: u32,
    pub truncated: bool,
}

impl From<Notes> for NotesDto {
    fn from(notes: Notes) -> Self {
        Self {
            has_macros: notes.has_macros,
            skipped_images: notes.skipped_images,
            skipped_objects: notes.skipped_objects,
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

/// Um arquivo gravado.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SavedFile {
    pub path: String,
}

/// Um anexo gravado, com o que o usuário precisa saber dele.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SavedAttachment {
    pub path: String,
    /// Se o arquivo leva a marca de "veio da internet", que liga as proteções do Windows.
    pub marked: bool,
    pub integrity: IntegrityDto,
}

/// O desfecho de salvar todos os anexos.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SavedBatch {
    pub folder: String,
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

    use office_preview::{
        Align, Block, Cell, Format, Image, ImageType, Inline, Marks, Notes, Paragraph, Preview, Role, Row, Table,
    };
    use serde_json::Value;

    use super::{
        AttachmentDto, AttachmentListing, DocumentInfo, DocumentPreviewDto, IntegrityDto, KindDto, OpenFailure,
        OpenOutcome, OpenVerdictDto, OriginDto, RecentDto, RecentStateDto, RiskDto, SavedAttachment, SavedBatch,
        Session, UnreadableDto, UnreadableReasonDto,
    };
    use crate::error::{IpcError, IpcErrorCode};

    type TestResult = Result<(), Box<dyn Error>>;

    fn json(text: &str) -> Result<Value, serde_json::Error> {
        serde_json::from_str(text)
    }

    #[test]
    fn document_info_wire_form() -> TestResult {
        let info = DocumentInfo {
            id: 3,
            name: "a.pdf".to_owned(),
            size: 10,
            path: None,
            parent_id: Some(1),
        };
        assert_eq!(
            serde_json::to_value(&info)?,
            json(r#"{"id":3,"name":"a.pdf","size":10,"path":null,"parentId":1}"#)?
        );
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
    fn saved_attachments_wire_form() -> TestResult {
        let saved = SavedAttachment {
            path: "C:\\x.zip".to_owned(),
            marked: false,
            integrity: IntegrityDto::Damaged,
        };
        assert_eq!(
            serde_json::to_value(&saved)?,
            json(r#"{"path":"C:\\x.zip","marked":false,"integrity":{"status":"damaged"}}"#)?
        );
        let batch = SavedBatch {
            folder: "C:\\".to_owned(),
            saved: 2,
            skipped: 1,
            suspect: vec!["x.zip".to_owned()],
            unmarked: 2,
            failed: Vec::new(),
        };
        assert_eq!(
            serde_json::to_value(&batch)?,
            json(r#"{"folder":"C:\\","saved":2,"skipped":1,"suspect":["x.zip"],"unmarked":2,"failed":[]}"#)?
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
        };
        assert_eq!(
            serde_json::to_value(&session)?,
            json(r#"{"documents":[],"failed":[],"opening":["a.pdf"]}"#)?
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
        let paragraph = |role, marker: Option<&str>, inlines| {
            Block::Paragraph(Paragraph {
                role,
                marker: marker.map(str::to_owned),
                align: Align::Center,
                inlines,
            })
        };
        let preview = Preview {
            format: Format::Odt,
            blocks: vec![
                paragraph(
                    Role::Heading(2),
                    None,
                    vec![
                        Inline::Text {
                            text: "a".to_owned(),
                            marks: Marks::ITALIC.with(Marks::BOLD, true),
                        },
                        Inline::Break,
                        Inline::Image(0),
                    ],
                ),
                Block::Table(Table {
                    rows: vec![Row {
                        cells: vec![Cell {
                            col_span: 2,
                            row_span: 1,
                            blocks: vec![paragraph(Role::ListItem(1), Some("1."), vec![])],
                        }],
                    }],
                }),
            ],
            images: vec![Image {
                kind: ImageType::Png,
                bytes: b"png".to_vec(),
            }],
            notes: Notes {
                has_macros: true,
                skipped_images: 1,
                skipped_objects: 2,
                truncated: false,
            },
        };
        let expected = json(
            r#"{"format":"odt",
                "blocks":[
                    {"type":"paragraph","role":{"kind":"heading","level":2},"marker":null,"align":"center",
                     "inlines":[{"type":"text","text":"a","marks":["bold","italic"]},{"type":"break"},{"type":"image","index":0}]},
                    {"type":"table","rows":[{"cells":[{"colSpan":2,"rowSpan":1,"blocks":[
                        {"type":"paragraph","role":{"kind":"list_item","level":1},"marker":"1.","align":"center","inlines":[]}]}]}]}],
                "images":[{"mimeType":"image/png","data":"cG5n"}],
                "notes":{"hasMacros":true,"skippedImages":1,"skippedObjects":2,"truncated":false}}"#,
        )?;
        assert_eq!(serde_json::to_value(DocumentPreviewDto::from(preview))?, expected);
        assert_eq!(serde_json::to_value(KindDto::Document)?, json(r#""document""#)?);
        Ok(())
    }
}
