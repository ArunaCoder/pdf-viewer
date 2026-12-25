//! A relação dos anexos de um PDF: uma planilha em CSV com o que se sabe de cada um e o SHA-256
//! do conteúdo.
//!
//! O arquivo é para abrir no Excel brasileiro com dois cliques: UTF-8 com a marca no começo, `;`
//! entre as colunas, quebra de linha do Windows e data de dia, mês e ano.
//!
//! O nome e a descrição são do autor do PDF, e a planilha executa a célula que parece fórmula.
//! Todo texto passa por [`cell`], que a desarma.
//!
//! O resumo é sempre o do conteúdo inteiro. Do anexo que não se leu até o fim, a coluna fica
//! vazia, e a da situação diz por quê.

use std::collections::HashSet;
use std::ops::ControlFlow;
use std::path::Path;
use std::sync::{Mutex, MutexGuard, PoisonError};

use pdf_attachments::date::PdfDate;
use pdf_attachments::file_name::{SafeFileName, safe_file_name};
use pdf_attachments::kind::{FileKind, ImageFormat, OpenVerdict, Risk};
use pdf_attachments::{
    Attachment, AttachmentIndex, ExtractError, ExtractLimits, Extracted, Integrity, Unreadable, UnreadableReason,
};

use crate::documents::{DocumentId, OpenDocument};
use crate::opened_copies::sha256;

/// Sem a marca, o Excel toma o arquivo por Windows-1252 e troca os acentos.
const BYTE_ORDER_MARK: &str = "\u{FEFF}";

const HEADER: Row<'_> = [
    "Nome",
    "Tipo",
    "Tamanho (bytes)",
    "Criado em",
    "Modificado em",
    "Fuso das datas",
    "Descrição",
    "SHA-256",
    "Situação",
];

const INCOMPLETE: &str = "Relação incompleta: parte da estrutura do PDF não pôde ser lida, e ele pode ter mais anexos que não aparecem aqui.";

/// Com que caractere uma célula começa para a planilha a tomar por fórmula; os largos valem nas
/// instalações em japonês e chinês.
const FORMULA_STARTS: &[char] = &['=', '+', '-', '@', '\t', '\r', '\n', '＝', '＋', '－', '＠'];

/// O que separa colunas ou linhas; a vírgula, nas instalações em inglês.
const NEEDS_QUOTES: &[char] = &[';', ',', '"', '\t', '\r', '\n'];

/// O maior texto de uma célula. O Excel parte em outra a que passa de 32 767 unidades de UTF-16,
/// e um caractere tem até duas.
const MAX_CELL_CHARS: usize = 16_000;

type Row<'a> = [&'a str; 9];

/// A relação pronta para gravar.
#[derive(Debug, PartialEq, Eq)]
pub struct Report {
    pub bytes: Vec<u8>,
    /// Quantos anexos ela tem.
    pub listed: usize,
    /// Os nomes do que ficou sem SHA-256.
    pub unread: Vec<String>,
    /// Se o PDF pode ter anexos que não estão nela.
    pub is_incomplete: bool,
}

/// O nome sugerido para a relação dos anexos do documento `name`.
pub fn suggested_name(name: &str) -> SafeFileName {
    let stem = Path::new(name).file_stem().unwrap_or_default().to_string_lossy();
    safe_file_name(&format!("{stem} - relação dos anexos.csv"))
}

/// Lê e resume cada anexo de `chosen`, dos que `index` achou em `document`. Com `is_whole`, a
/// relação é do documento inteiro, e leva também o que ele cita e não traz.
///
/// `advance` recebe quantos já foram, antes de cada um e no fim, e é quem interrompe;
/// interrompida, não há relação.
pub fn build(
    document: &OpenDocument,
    index: &AttachmentIndex,
    chosen: &[&Attachment],
    is_whole: bool,
    mut advance: impl FnMut(usize) -> ControlFlow<()>,
) -> Option<Report> {
    let (missing, is_incomplete) = if is_whole {
        (index.unreadable(), index.is_incomplete())
    } else {
        (&[][..], false)
    };
    let mut text = BYTE_ORDER_MARK.to_owned();
    let mut unread = Vec::new();
    push_row(&mut text, &HEADER);
    for (done, attachment) in chosen.iter().enumerate() {
        if advance(done).is_break() {
            return None;
        }
        let content = Content::from(document.extract(index, attachment.id, ExtractLimits::default()));
        if content.sha256.is_empty() {
            unread.push(attachment.name.clone());
        }
        push_attachment(&mut text, attachment, &content);
    }
    if advance(chosen.len()).is_break() {
        return None;
    }
    for item in missing {
        unread.push(push_missing(&mut text, item));
    }
    if is_incomplete {
        push_row(&mut text, &[INCOMPLETE, "", "", "", "", "", "", "", ""]);
    }
    Some(Report {
        bytes: text.into_bytes(),
        listed: chosen.len(),
        unread,
        is_incomplete,
    })
}

/// O que a relação diz do conteúdo de um anexo.
struct Content {
    /// Vazios quando ele não foi lido inteiro.
    size: String,
    sha256: String,
    status: String,
}

impl From<Result<Extracted, ExtractError>> for Content {
    fn from(extracted: Result<Extracted, ExtractError>) -> Self {
        let unread = |status: String| Self {
            size: String::new(),
            sha256: String::new(),
            status,
        };
        let Extracted { bytes, integrity } = match extracted {
            Ok(extracted) => extracted,
            Err(ExtractError::TooLarge { limit }) => {
                let limit = limit / (1024 * 1024);
                return unread(format!("Não foi lido: passa de {limit} MB, que é o limite do Violeta"));
            }
            Err(ExtractError::Decode(_) | ExtractError::UnknownAttachment(_)) => {
                return unread(
                    "Não foi lido: o conteúdo está danificado, ou usa uma compressão ou proteção que o Violeta não lê"
                        .to_owned(),
                );
            }
        };
        let status = match integrity {
            Integrity::Damaged => {
                return unread("Danificado dentro do PDF: só uma parte pôde ser lida".to_owned());
            }
            Integrity::ChecksumMatches => "Confere com o código de verificação (MD5) que o PDF declara".to_owned(),
            Integrity::SizeMatches => "Confere com o tamanho que o PDF declara".to_owned(),
            Integrity::NotDeclared => "Lido inteiro; o PDF não declara com que conferir".to_owned(),
            Integrity::SizeMismatch { declared, .. } => {
                format!("Diferente do que o PDF declara: o tamanho seria de {declared} bytes")
            }
            Integrity::ChecksumMismatch => {
                "Diferente do que o PDF declara: o código de verificação (MD5) não confere".to_owned()
            }
        };
        Self {
            size: bytes.len().to_string(),
            sha256: sha256(&bytes),
            status,
        }
    }
}

fn push_attachment(text: &mut String, attachment: &Attachment, content: &Content) {
    let date = |date: Option<PdfDate>| date.map(excel_date).unwrap_or_default();
    push_row(
        text,
        &[
            &attachment.name,
            type_label(attachment),
            &content.size,
            &date(attachment.created),
            &date(attachment.modified),
            &zones(attachment),
            attachment.description.as_deref().unwrap_or_default(),
            &content.sha256,
            &content.status,
        ],
    );
}

/// Põe na relação o que o PDF cita e não traz, e devolve o nome com que ele ficou.
fn push_missing(text: &mut String, item: &Unreadable) -> String {
    let name = item.name.as_deref().unwrap_or("Arquivo sem nome");
    let status = match item.reason {
        UnreadableReason::NotEmbedded => "Fora do PDF: o documento só cita o arquivo",
        UnreadableReason::MissingStream => "Perdido: está na lista do PDF, mas o conteúdo não foi encontrado",
    };
    push_row(text, &[name, "", "", "", "", "", "", "", status]);
    name.to_owned()
}

fn push_row(text: &mut String, row: &Row<'_>) {
    for (position, value) in row.iter().enumerate() {
        if position > 0 {
            text.push(';');
        }
        text.push_str(&cell(value));
    }
    text.push_str("\r\n");
}

/// `text` como uma célula: sem virar fórmula, sem se espalhar pelas vizinhas e de um tamanho que
/// a planilha guarda. Com o apóstrofo à frente, que fica à vista, ela já não começa como fórmula.
fn cell(text: &str) -> String {
    let mut value = String::with_capacity(text.len());
    if text.trim_start_matches(' ').starts_with(FORMULA_STARTS) {
        value.push('\'');
    }
    match text.char_indices().nth(MAX_CELL_CHARS) {
        Some((end, _)) => {
            value.push_str(text.get(..end).unwrap_or(text));
            value.push('…');
        }
        None => value.push_str(text),
    }
    if value.contains(NEEDS_QUOTES) {
        format!("\"{}\"", value.replace('"', "\"\""))
    } else {
        value
    }
}

/// O tipo que o núcleo reconheceu. O que pede cuidado para abrir vem antes do que ele mostraria:
/// o `.bat` é um texto, e o que importa dizer dele é outra coisa.
fn type_label(attachment: &Attachment) -> &'static str {
    match (attachment.open_verdict(), attachment.kind()) {
        (OpenVerdict::Blocked, _) => "Pode executar código",
        (_, FileKind::Pdf) => "PDF",
        (_, FileKind::Image(format)) => image_label(format),
        (_, FileKind::Document) => "Documento",
        (OpenVerdict::Confirm(risk), _) => match risk {
            Risk::WebPage => "Página da web",
            Risk::Archive => "Arquivo compactado",
            Risk::Office => "Documento do Office em formato antigo",
            Risk::WindowsFeature => "Convite de assistência remota ou cartão de contato",
        },
        (OpenVerdict::Free, FileKind::Text) => "Texto",
        (OpenVerdict::Free, FileKind::Other) => "Outro",
    }
}

const fn image_label(format: ImageFormat) -> &'static str {
    match format {
        ImageFormat::Png => "Imagem PNG",
        ImageFormat::Jpeg => "Imagem JPEG",
        ImageFormat::Gif => "Imagem GIF",
        ImageFormat::Webp => "Imagem WebP",
        ImageFormat::Bmp => "Imagem BMP",
        ImageFormat::Ico => "Ícone",
        ImageFormat::Avif => "Imagem AVIF",
        ImageFormat::Svg => "Imagem SVG",
    }
}

/// A data na forma que o Excel brasileiro lê, na hora em que o PDF a declara: o fuso vai noutra
/// coluna, porque junto dela a célula viraria texto.
fn excel_date(date: PdfDate) -> String {
    let ((year, month, day), (hour, minute, second)) = (date.date(), date.time());
    format!("{day:02}/{month:02}/{year:04} {hour:02}:{minute:02}:{second:02}")
}

/// O fuso das datas do anexo; quando não é o mesmo nas duas, o de cada uma.
fn zones(attachment: &Attachment) -> String {
    match (attachment.created.map(zone), attachment.modified.map(zone)) {
        (Some(created), Some(modified)) if created != modified => {
            format!("Criado: {created}. Modificado: {modified}")
        }
        (Some(zone), _) | (None, Some(zone)) => zone,
        (None, None) => String::new(),
    }
}

fn zone(date: PdfDate) -> String {
    match date.offset_minutes() {
        None => "Não declarado".to_owned(),
        Some(0) => "UTC".to_owned(),
        Some(offset) => {
            let sign = if offset < 0 { '-' } else { '+' };
            let offset = offset.unsigned_abs();
            format!("UTC{sign}{:02}:{:02}", offset / 60, offset % 60)
        }
    }
}

/// De que documentos a pessoa mandou parar a relação em andamento.
#[derive(Default)]
pub struct StoppedReports(Mutex<HashSet<DocumentId>>);

impl StoppedReports {
    /// Começa uma relação do documento `id`: o que se mandou parar era a anterior.
    pub fn begin(&self, id: DocumentId) {
        self.ids().remove(&id);
    }

    /// Manda parar a relação do documento `id`.
    pub fn stop(&self, id: DocumentId) {
        self.ids().insert(id);
    }

    /// Se a relação do documento `id` deve parar.
    pub fn is_stopped(&self, id: DocumentId) -> bool {
        self.ids().contains(&id)
    }

    fn ids(&self) -> MutexGuard<'_, HashSet<DocumentId>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[cfg(test)]
mod tests {
    use std::error::Error;
    use std::ops::ControlFlow;
    use std::sync::Arc;

    use lopdf::{Stream, dictionary};
    use pdf_attachments::date::PdfDate;
    use pdf_attachments::{Attachment, AttachmentId, AttachmentIndex, ExtractError, Origin};

    use super::{
        Content, HEADER, MAX_CELL_CHARS, Report, StoppedReports, build, cell, push_attachment, suggested_name,
        type_label,
    };
    use crate::documents::{Documents, OpenDocument};
    use crate::ipc::test_pdf::{pdf_with, pdf_with_specs, pdf_with_streams};

    type TestResult = Result<(), Box<dyn Error>>;

    /// O SHA-256 de `abc`, o do exemplo da norma (FIPS 180-2).
    const SHA256_OF_ABC: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

    fn open(pdf: Vec<u8>) -> Result<(Arc<OpenDocument>, Arc<AttachmentIndex>), Box<dyn Error>> {
        let document = Documents::default().open_attachment("a.pdf".to_owned(), 0, AttachmentId::new(0), pdf)?;
        let index = document.attachments(None)?;
        Ok((document, index))
    }

    fn whole(document: &OpenDocument, index: &AttachmentIndex) -> Option<Report> {
        let all: Vec<&Attachment> = index.attachments().collect();
        build(document, index, &all, true, |_| ControlFlow::Continue(()))
    }

    /// As linhas depois do cabeçalho, sem a marca do começo.
    fn rows(report: &Report) -> Result<Vec<String>, Box<dyn Error>> {
        let text = std::str::from_utf8(&report.bytes)?;
        let lines = text.strip_prefix('\u{FEFF}').ok_or("a marca de UTF-8")?;
        let mut lines = lines.split("\r\n").map(str::to_owned);
        assert_eq!(lines.next(), Some(HEADER.join(";")));
        let mut lines: Vec<String> = lines.collect();
        assert_eq!(lines.pop().as_deref(), Some(""), "a última linha também termina");
        Ok(lines)
    }

    fn attachment(name: &str) -> Attachment {
        Attachment {
            id: AttachmentId::new(0),
            name: name.to_owned(),
            description: None,
            mime_type: None,
            declared_size: None,
            created: None,
            modified: None,
            has_checksum: false,
            relationship: None,
            origin: Origin::Document,
            folder: Vec::new(),
        }
    }

    #[test]
    fn each_attachment_is_a_line_with_the_hash_of_its_content() -> TestResult {
        let (document, index) = open(pdf_with(&[("ação.xml", b"abc"), ("vazio.txt", b"")])?)?;
        let report = whole(&document, &index).ok_or("a relação")?;
        let empty = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
        assert_eq!(
            rows(&report)?,
            [
                format!("ação.xml;Texto;3;;;;;{SHA256_OF_ABC};\"Lido inteiro; o PDF não declara com que conferir\""),
                format!("vazio.txt;Texto;0;;;;;{empty};\"Lido inteiro; o PDF não declara com que conferir\""),
            ]
        );
        assert_eq!((report.listed, report.unread.len()), (2, 0));
        assert!(!report.is_incomplete);
        Ok(())
    }

    #[test]
    fn a_cell_never_becomes_a_formula() {
        for start in ["=", "+", "-", "@", "\t", "\r", "\n", "＝", "＋", "－", "＠", "  ="] {
            let value = cell(&format!("{start}1+1"));
            assert!(
                value.trim_start_matches('"').starts_with('\''),
                "{start:?} virou {value:?}"
            );
        }
        assert_eq!(cell("nota-1=2.xml"), "nota-1=2.xml", "só o começo arma a célula");
    }

    #[test]
    fn a_cell_never_spills_over_the_others() {
        assert_eq!(cell("a;b"), "\"a;b\"");
        assert_eq!(cell("a,=1+1"), "\"a,=1+1\"", "onde a vírgula separa, ela também");
        assert_eq!(cell("diz \"sim\""), "\"diz \"\"sim\"\"\"");
        assert_eq!(cell("=1\";=2"), "\"'=1\"\";=2\"");
        assert_eq!(cell("uma\r\nduas"), "\"uma\r\nduas\"");
        let long = cell(&"é".repeat(MAX_CELL_CHARS + 1));
        assert_eq!(long.chars().count(), MAX_CELL_CHARS + 1, "cortada, com as reticências");
        assert!(long.ends_with('…'));
    }

    #[test]
    fn dates_are_the_declared_ones_in_the_brazilian_form() {
        let mut one = attachment("nota.xml");
        one.created = PdfDate::parse("D:20240309140507-03'00'");
        one.modified = PdfDate::parse("D:20240310081500-03'00'");
        one.description = Some("Nota fiscal; via do cliente".to_owned());
        let line = |one: &Attachment| {
            let mut text = String::new();
            let content = Content {
                size: String::new(),
                sha256: String::new(),
                status: String::new(),
            };
            push_attachment(&mut text, one, &content);
            text
        };
        assert_eq!(
            line(&one),
            "nota.xml;Texto;;09/03/2024 14:05:07;10/03/2024 08:15:00;UTC-03:00;\"Nota fiscal; via do cliente\";;\r\n"
        );
        one.modified = PdfDate::parse("D:20240310111500Z");
        assert!(line(&one).contains(";Criado: UTC-03:00. Modificado: UTC;"));
        one.created = None;
        one.modified = PdfDate::parse("D:20240310");
        assert!(line(&one).contains(";;10/03/2024 00:00:00;Não declarado;"));
    }

    #[test]
    fn what_was_not_read_whole_has_no_hash_and_says_why() -> TestResult {
        let mut damaged = Stream::new(dictionary! {}, b"conteudo que se repete ".repeat(200));
        damaged.compress()?;
        damaged.content.truncate(damaged.content.len() / 2);
        let unknown = Stream::new(dictionary! { "Filter" => "NaoExiste" }, b"abc".to_vec());
        let (document, index) = open(pdf_with_streams(vec![
            ("cortado.txt", damaged),
            ("inteiro.txt", Stream::new(dictionary! {}, b"abc".to_vec())),
            ("outro.txt", unknown),
        ])?)?;
        let report = whole(&document, &index).ok_or("a relação")?;
        let rows = rows(&report)?;
        let [cut, good, undecodable] = &rows[..] else {
            return Err(format!("eram três linhas: {rows:?}").into());
        };
        assert_eq!(
            cut,
            "cortado.txt;Texto;;;;;;;Danificado dentro do PDF: só uma parte pôde ser lida"
        );
        assert!(good.contains(SHA256_OF_ABC), "a falha de um não interrompe os outros");
        assert!(undecodable.starts_with("outro.txt;Texto;;;;;;;\"Não foi lido: "));
        assert_eq!(report.unread, ["cortado.txt", "outro.txt"]);

        let large = Content::from(Err(ExtractError::TooLarge { limit: 512 << 20 }));
        assert_eq!((large.size.as_str(), large.sha256.as_str()), ("", ""));
        assert_eq!(large.status, "Não foi lido: passa de 512 MB, que é o limite do Violeta");
        Ok(())
    }

    #[test]
    fn what_differs_from_the_declared_is_said() -> TestResult {
        let declaring = |size: i64| {
            let params = dictionary! { "Size" => size };
            Stream::new(dictionary! { "Params" => params }, b"abc".to_vec())
        };
        let (document, index) = open(pdf_with_streams(vec![
            ("a.txt", declaring(3)),
            ("b.txt", declaring(9)),
        ])?)?;
        let report = whole(&document, &index).ok_or("a relação")?;
        let rows = rows(&report)?;
        let status: Vec<&str> = rows.iter().filter_map(|row| row.rsplit(';').next()).collect();
        assert_eq!(
            status,
            [
                "Confere com o tamanho que o PDF declara",
                "Diferente do que o PDF declara: o tamanho seria de 9 bytes"
            ]
        );
        Ok(())
    }

    #[test]
    fn the_whole_report_has_what_the_document_only_mentions() -> TestResult {
        let content = Stream::new(dictionary! {}, b"abc".to_vec());
        let (document, index) = open(pdf_with_specs(vec![
            ("nota.xml", Some(content)),
            ("=externo.txt", None),
        ])?)?;
        let report = whole(&document, &index).ok_or("a relação")?;
        let last = rows(&report)?.pop().ok_or("a linha do citado")?;
        assert_eq!(last, "'=externo.txt;;;;;;;;Fora do PDF: o documento só cita o arquivo");
        assert_eq!((report.listed, report.unread), (1, vec!["=externo.txt".to_owned()]));

        let chosen: Vec<&Attachment> = index.attachments().collect();
        let some = build(&document, &index, &chosen, false, |_| ControlFlow::Continue(())).ok_or("a relação")?;
        assert_eq!(rows(&some)?.len(), 1, "a dos escolhidos é só deles");
        Ok(())
    }

    #[test]
    fn a_list_that_may_miss_attachments_says_so_in_the_file() -> TestResult {
        let mut pdf = pdf_with(&[("nota.xml", b"abc")])?;
        let kids = pdf.windows(5).position(|bytes| bytes == b"/Kids").ok_or("as páginas")?;
        pdf.splice(kids..kids + 5, *b"/Kidz");
        let (document, index) = open(pdf)?;
        let report = whole(&document, &index).ok_or("a relação")?;
        assert!(report.is_incomplete);
        let last = rows(&report)?.pop().ok_or("a última linha")?;
        assert!(last.starts_with("\"Relação incompleta: "), "{last}");

        let chosen: Vec<&Attachment> = index.attachments().collect();
        let some = build(&document, &index, &chosen, false, |_| ControlFlow::Continue(())).ok_or("a relação")?;
        assert!(!some.is_incomplete, "dos escolhidos não falta nenhum");
        Ok(())
    }

    #[test]
    fn a_stopped_report_is_no_report() -> TestResult {
        let (document, index) = open(pdf_with(&[("a.txt", b"1"), ("b.txt", b"2"), ("c.txt", b"3")])?)?;
        let all: Vec<&Attachment> = index.attachments().collect();
        let stopped = StoppedReports::default();
        stopped.stop(document.id);
        stopped.begin(document.id);
        let mut seen = Vec::new();
        let report = build(&document, &index, &all, true, |done| {
            seen.push(done);
            if done == 1 {
                stopped.stop(document.id);
            }
            if stopped.is_stopped(document.id) {
                ControlFlow::Break(())
            } else {
                ControlFlow::Continue(())
            }
        });
        assert_eq!(report, None);
        assert_eq!(seen, [0, 1], "o pedido de parar da relação anterior não vale para esta");
        Ok(())
    }

    #[test]
    fn the_type_is_the_one_that_matters_to_who_opens_it() {
        for (name, expected) in [
            ("contrato.pdf", "PDF"),
            ("foto.png", "Imagem PNG"),
            ("minuta.docx", "Documento"),
            ("nota.xml", "Texto"),
            ("fotos.zip", "Arquivo compactado"),
            ("pagina.html", "Página da web"),
            ("limpar.bat", "Pode executar código"),
            ("planilha.xlsx", "Outro"),
        ] {
            assert_eq!(type_label(&attachment(name)), expected, "{name}");
        }
    }

    #[test]
    fn the_name_is_the_one_of_the_document() {
        assert_eq!(
            suggested_name("contrato.pdf").as_str(),
            "contrato - relação dos anexos.csv"
        );
    }
}
