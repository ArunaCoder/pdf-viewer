//! Os comandos dos anexos: listar, ver, conferir, abrir e salvar.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use pdf_attachments::file_name::SafeFileName;
use pdf_attachments::kind::{FileKind, OpenVerdict, open_verdict};
use pdf_attachments::{Attachment, AttachmentId, AttachmentIndex, ExtractLimits, Extracted, Integrity};
use tauri::ipc::Response;
use tauri::{AppHandle, Runtime};
use tauri_plugin_opener::OpenerExt as _;

use super::dto::{
    AttachmentListing, DocumentInfo, DocumentPreviewDto, IntegrityDto, OpenFailure, SavedAttachment, SavedBatch,
};
use super::{blocking, file_dialog, state_of};
use crate::documents::{DocumentId, OpenDocument, display_name};
use crate::error::{IpcError, IpcErrorCode};
use crate::fs_ops::{Downloaded, write_downloaded, write_new};
use crate::state::AppState;

/// O maior anexo que a prévia dentro do app recebe. A prévia de imagem e texto vive na
/// memória do webview; o arquivo maior que isso se salva ou se abre fora.
const MAX_PREVIEW_BYTES: u64 = 64 * 1024 * 1024;

/// Os anexos do documento, lendo o índice na primeira chamada. `password` é a senha que o
/// usuário já deu ao pdf.js para desenhar o documento; o webview a repassa porque o índice
/// é lido por outro leitor, que também precisa dela.
#[tauri::command]
pub async fn list_attachments<R: Runtime>(
    document_id: DocumentId,
    password: Option<String>,
    app: AppHandle<R>,
) -> Result<AttachmentListing, IpcError> {
    blocking(move || {
        let document = state_of(&app).documents.get(document_id)?;
        let index = document.attachments(password.as_deref())?;
        log::info!("document {document_id} has {} attachments", index.attachments().len());
        if index.is_incomplete() {
            log::warn!("part of the attachment list of document {document_id} could not be read");
        }
        Ok(AttachmentListing::from(index.as_ref()))
    })
    .await
}

/// Quanto de um anexo de texto vai para a prévia. Ela mostra 400 mil caracteres
/// (`MAX_PREVIEW_CHARS`, em `attachments.ts`), e isto passa deles em qualquer codificação,
/// que é como o webview sabe que há mais.
const MAX_TEXT_PREVIEW_BYTES: usize = 1_600_000;

/// Os bytes do anexo para a prévia dentro do app; de um texto longo, só o começo.
#[tauri::command]
pub async fn attachment_bytes<R: Runtime>(
    document_id: DocumentId,
    attachment_id: u32,
    app: AppHandle<R>,
) -> Result<Response, IpcError> {
    blocking(move || {
        let document = state_of(&app).documents.get(document_id)?;
        let (attachment, extracted) = extract(&document, attachment_id, MAX_PREVIEW_BYTES)?;
        let mut bytes = extracted.bytes;
        if attachment.kind() == FileKind::Text {
            cut_text(&mut bytes, MAX_TEXT_PREVIEW_BYTES);
        }
        Ok(Response::new(bytes))
    })
    .await
}

/// Corta o texto em `limit` bytes sem partir um caractere: o webview toma por Windows-1252 o
/// que não é UTF-8 até o fim.
fn cut_text(bytes: &mut Vec<u8>, limit: usize) {
    if bytes.len() <= limit {
        return;
    }
    bytes.truncate(limit);
    let whole = match std::str::from_utf8(bytes) {
        Err(error) if error.error_len().is_none() => error.valid_up_to(),
        _ => bytes.len(),
    };
    bytes.truncate(whole);
}

/// A prévia de leitura do anexo `.docx` ou `.odt`.
///
/// O formato é decidido pelo conteúdo, no núcleo (`office_preview`), e não pelo tipo que o
/// painel mostra: o anexo de nome `.docx` que não é um documento do Word é recusado aqui,
/// e o webview recebe só blocos com tipo, nunca o arquivo nem HTML.
#[tauri::command]
pub async fn attachment_document_preview<R: Runtime>(
    document_id: DocumentId,
    attachment_id: u32,
    app: AppHandle<R>,
) -> Result<DocumentPreviewDto, IpcError> {
    blocking(move || {
        let document = state_of(&app).documents.get(document_id)?;
        let (attachment, extracted) = extract(&document, attachment_id, MAX_PREVIEW_BYTES)?;
        let preview = office_preview::read(&extracted.bytes, &office_preview::Limits::default())?;
        if preview.notes.has_macros {
            log::warn!("attachment {} of document {document_id} carries macros", attachment.id);
        }
        Ok(DocumentPreviewDto::from(preview))
    })
    .await
}

/// Confere o anexo contra o tamanho e o MD5 que o PDF declara.
#[tauri::command]
pub async fn verify_attachment<R: Runtime>(
    document_id: DocumentId,
    attachment_id: u32,
    app: AppHandle<R>,
) -> Result<IntegrityDto, IpcError> {
    blocking(move || {
        let document = state_of(&app).documents.get(document_id)?;
        if let Some(integrity) = document.checked(AttachmentId::new(attachment_id)) {
            return Ok(integrity.into());
        }
        let (_, extracted) = extract(&document, attachment_id, ExtractLimits::default().max_bytes)?;
        Ok(extracted.integrity.into())
    })
    .await
}

/// Abre o anexo PDF numa aba nova, como documento próprio.
#[tauri::command]
pub async fn open_attachment_as_document<R: Runtime>(
    document_id: DocumentId,
    attachment_id: u32,
    app: AppHandle<R>,
) -> Result<DocumentInfo, IpcError> {
    blocking(move || open_as_document(&state_of(&app), document_id, AttachmentId::new(attachment_id))).await
}

/// Abre como documento o anexo PDF `attachment` do documento `parent`.
pub fn open_as_document(
    state: &AppState,
    parent: DocumentId,
    attachment: AttachmentId,
) -> Result<DocumentInfo, IpcError> {
    let document = state.documents.get(parent)?;
    // O teto de extrair, e não o de um arquivo aberto do disco: aqui os bytes ainda não
    // existem, e quem diz quantos são é o PDF.
    let (attachment, extracted) = extract(&document, attachment.get(), ExtractLimits::default().max_bytes)?;
    let opened = state
        .documents
        .open_attachment(attachment.name, parent, attachment.id, extracted.bytes)?;
    log::info!(
        "opened attachment {} of document {parent} as document {}",
        attachment.id,
        opened.id
    );
    Ok(DocumentInfo::from(opened.as_ref()))
}

/// Salva o anexo onde o usuário escolher.
#[tauri::command]
pub async fn save_attachment<R: Runtime>(
    document_id: DocumentId,
    attachment_id: u32,
    app: AppHandle<R>,
) -> Result<Option<SavedAttachment>, IpcError> {
    blocking(move || {
        let state = state_of(&app);
        let document = state.documents.get(document_id)?;
        let index = read_index(&document)?;
        let attachment = find(&index, attachment_id)?;
        let name = attachment.file_name();
        let mut dialog = file_dialog(&app, "Salvar anexo").set_file_name(name.as_str());
        if let Some(ext) = name.extension() {
            dialog = dialog.add_filter(ext.to_uppercase(), &[ext.as_str()]);
        }
        let Some(path) = dialog
            .add_filter("Todos os arquivos", &["*"])
            .blocking_save_file()
            .and_then(|path| path.into_path().ok())
        else {
            return Ok(None);
        };
        let writing = state.closing.writing(display_name(&path));
        let extracted = index.extract(document.opened_bytes(), attachment.id, ExtractLimits::default())?;
        warn_on_integrity(attachment, extracted.integrity);
        let saved =
            write_downloaded(&path, &extracted.bytes).map_err(|error| IpcError::io("saving the attachment", &error))?;
        writing.done();
        Ok(Some(SavedAttachment {
            place: state.saved_places.add(&saved.path),
            path: saved.path.display().to_string(),
            marked: saved.is_marked,
            integrity: extracted.integrity.into(),
        }))
    })
    .await
}

/// Salva os anexos `attachment_ids` — todos, sem ela — numa pasta, sem sobrescrever nada que
/// já esteja nela. Com `include_blocked` falso, os que o app se recusa a abrir ficam de fora.
#[tauri::command]
pub async fn save_attachments<R: Runtime>(
    document_id: DocumentId,
    attachment_ids: Option<Vec<u32>>,
    include_blocked: bool,
    app: AppHandle<R>,
) -> Result<Option<SavedBatch>, IpcError> {
    blocking(move || {
        let state = state_of(&app);
        let document = state.documents.get(document_id)?;
        let index = read_index(&document)?;
        let chosen = choose(&index, attachment_ids.as_deref())?;
        let Some(folder) = file_dialog(&app, "Salvar os anexos na pasta")
            .blocking_pick_folder()
            .and_then(|path| path.into_path().ok())
        else {
            return Ok(None);
        };
        let writing = state
            .closing
            .writing(format!("anexos na pasta {}", display_name(&folder)));
        let (mut batch, first) = save_into(&index, document.opened_bytes(), &chosen, &folder, include_blocked);
        batch.place = first.map(|path| state.saved_places.add(&path));
        if batch.failed.is_empty() {
            writing.done();
        }
        Ok(Some(batch))
    })
    .await
}

/// Os anexos `ids` — todos, sem ela —, cada um uma vez e na ordem do documento. Pedir um que
/// não existe é erro do pedido, e nada é gravado.
pub(super) fn choose<'a>(index: &'a AttachmentIndex, ids: Option<&[u32]>) -> Result<Vec<&'a Attachment>, IpcError> {
    let Some(ids) = ids else {
        return Ok(index.attachments().collect());
    };
    let wanted = ids
        .iter()
        .map(|&id| find(index, id).map(|attachment| attachment.id))
        .collect::<Result<HashSet<_>, _>>()?;
    Ok(index
        .attachments()
        .filter(|attachment| wanted.contains(&attachment.id))
        .collect())
}

/// Grava em `folder` cada anexo de `chosen`, dos que `index` achou em `source`; a falha de um
/// não interrompe os outros. Devolve também onde ficou o primeiro.
fn save_into(
    index: &AttachmentIndex,
    source: &[u8],
    chosen: &[&Attachment],
    folder: &Path,
    include_blocked: bool,
) -> (SavedBatch, Option<PathBuf>) {
    let mut first = None;
    let mut used = HashSet::new();
    let mut batch = SavedBatch {
        folder: folder.display().to_string(),
        place: None,
        saved: 0,
        skipped: 0,
        suspect: Vec::new(),
        unmarked: 0,
        failed: Vec::new(),
    };
    for &attachment in chosen {
        let verdict = attachment.open_verdict();
        if !include_blocked && verdict == OpenVerdict::Blocked {
            batch.skipped += 1;
            continue;
        }
        let written = index
            .extract(source, attachment.id, ExtractLimits::default())
            .map_err(IpcError::from)
            .and_then(|extracted| save_one_into(attachment, &extracted, folder, &used));
        match written {
            Ok((file, integrity)) => {
                let name = file
                    .path
                    .file_name()
                    .map(|name| name.to_string_lossy().into_owned())
                    .unwrap_or_default();
                used.insert(name.to_lowercase());
                batch.saved += 1;
                batch.unmarked += usize::from(!file.is_marked && verdict != OpenVerdict::Free);
                if integrity.is_suspect() {
                    batch.suspect.push(name);
                }
                first.get_or_insert(file.path);
            }
            Err(error) => batch.failed.push(OpenFailure {
                name: attachment.name.clone(),
                error,
            }),
        }
    }
    (batch, first)
}

/// Grava um anexo em `folder` com um nome que não esteja em `used` nem na pasta.
fn save_one_into(
    attachment: &Attachment,
    extracted: &Extracted,
    folder: &Path,
    used: &HashSet<String>,
) -> Result<(Downloaded, Integrity), IpcError> {
    warn_on_integrity(attachment, extracted.integrity);
    let file = write_new(folder, &attachment.file_name(), &extracted.bytes, used)
        .map_err(|error| IpcError::io("saving an attachment", &error))?;
    Ok((file, extracted.integrity))
}

/// Abre o anexo com o programa padrão do sistema, a partir de uma cópia somente leitura na
/// pasta própria do app (vide `opened_copies`), e devolve o que a conferência dele concluiu.
///
/// A régua é a de [`authorize_open`], e vale aqui, e não no webview, porque é aqui que o
/// arquivo é entregue ao sistema. Sem a marca de "veio da internet" ele também não abre: é
/// ela que faz o Windows desconfiar dele.
#[tauri::command]
pub async fn open_attachment_externally<R: Runtime>(
    document_id: DocumentId,
    attachment_id: u32,
    confirmed: bool,
    app: AppHandle<R>,
) -> Result<IntegrityDto, IpcError> {
    blocking(move || {
        let state = state_of(&app);
        let document = state.documents.get(document_id)?;
        let index = read_index(&document)?;
        let attachment = find(&index, attachment_id)?;
        let name = attachment.file_name();
        authorize_open(&name, confirmed)?;
        let writing = state.closing.writing(name.as_str());
        let extracted = index.extract(document.opened_bytes(), attachment.id, ExtractLimits::default())?;
        warn_on_integrity(attachment, extracted.integrity);
        let path = state
            .opened_copies
            .place((document_id, attachment_id), &name, &extracted.bytes)
            .map_err(|error| IpcError::io("writing the attachment to open", &error))?
            .ok_or_else(|| {
                IpcError::new(
                    IpcErrorCode::DownloadMarkFailed,
                    format!("{name} could not be marked as downloaded"),
                )
            })?;
        app.opener()
            .open_path(path.to_string_lossy(), None::<&str>)
            .map_err(|error| IpcError::new(IpcErrorCode::Io, format!("opening the attachment: {error}")))?;
        writing.done();
        Ok(extracted.integrity.into())
    })
    .await
}

/// Se o anexo de nome `name` pode ser entregue ao programa padrão: o que executa código,
/// nunca — o anexo é do autor do PDF, e abrir um `.exe` com um clique é executá-lo —, e o que
/// pede confirmação, só com `confirmed`.
fn authorize_open(name: &SafeFileName, confirmed: bool) -> Result<(), IpcError> {
    match open_verdict(name) {
        OpenVerdict::Blocked => Err(IpcError::new(
            IpcErrorCode::BlockedExecutable,
            format!("{name} can run code"),
        )),
        OpenVerdict::Confirm(risk) if !confirmed => Err(IpcError::new(
            IpcErrorCode::ConfirmationRequired,
            format!("{name} needs a confirmation before it is opened: {risk:?}"),
        )),
        OpenVerdict::Confirm(_) | OpenVerdict::Free => Ok(()),
    }
}

/// O índice já lido do documento, ou o que dá para ler sem senha.
pub(super) fn read_index(document: &OpenDocument) -> Result<Arc<AttachmentIndex>, IpcError> {
    match document.attachments_if_read() {
        Some(index) => Ok(index),
        None => Ok(document.attachments(None)?),
    }
}

pub(super) fn find(index: &AttachmentIndex, attachment_id: u32) -> Result<&Attachment, IpcError> {
    index.get(AttachmentId::new(attachment_id)).ok_or_else(|| {
        IpcError::new(
            IpcErrorCode::UnknownAttachment,
            format!("there is no attachment {attachment_id}"),
        )
    })
}

/// O anexo e os bytes dele, extraídos com o teto `max_bytes`.
pub(super) fn extract(
    document: &OpenDocument,
    attachment_id: u32,
    max_bytes: u64,
) -> Result<(Attachment, Extracted), IpcError> {
    let index = read_index(document)?;
    let attachment = find(&index, attachment_id)?.clone();
    let extracted = document.extract(&index, attachment.id, ExtractLimits { max_bytes })?;
    Ok((attachment, extracted))
}

/// A conferência que falhou não impede salvar nem abrir — o arquivo é do usuário, que é
/// avisado na tela —, e fica também no log, que é onde se investiga um anexo adulterado.
fn warn_on_integrity(attachment: &Attachment, integrity: Integrity) {
    if integrity.is_suspect() {
        log::warn!(
            "attachment {} is not what the PDF declares: {integrity:?}",
            attachment.id
        );
    }
}

#[cfg(test)]
pub mod test_pdf {
    //! Os PDFs com anexos que os testes dos comandos leem.

    use std::error::Error;

    use lopdf::{Document, Object, Stream, StringFormat, dictionary};

    /// Um PDF com anexos de nomes dados, todos na árvore de nomes.
    pub fn pdf_with(files: &[(&str, &[u8])]) -> Result<Vec<u8>, Box<dyn Error>> {
        let stream = |content: &[u8]| Stream::new(dictionary! { "Type" => "EmbeddedFile" }, content.to_vec());
        pdf_with_streams(files.iter().map(|&(name, content)| (name, stream(content))).collect())
    }

    pub fn pdf_with_streams(files: Vec<(&str, Stream)>) -> Result<Vec<u8>, Box<dyn Error>> {
        pdf_with_specs(files.into_iter().map(|(name, stream)| (name, Some(stream))).collect())
    }

    /// Um PDF que cita os arquivos de nomes dados; o que vem sem stream não está dentro dele.
    pub fn pdf_with_specs(files: Vec<(&str, Option<Stream>)>) -> Result<Vec<u8>, Box<dyn Error>> {
        let mut doc = Document::with_version("1.7");
        let pages = doc.new_object_id();
        let page = doc.add_object(dictionary! { "Type" => "Page", "Parent" => pages });
        doc.set_object(
            pages,
            dictionary! { "Type" => "Pages", "Kids" => vec![page.into()], "Count" => 1 },
        );
        let mut names = Vec::new();
        for (name, stream) in files {
            let text = Object::String(name.as_bytes().to_vec(), StringFormat::Literal);
            let mut spec = dictionary! { "Type" => "Filespec", "F" => text.clone() };
            if let Some(stream) = stream {
                spec.set("EF", dictionary! { "F" => doc.add_object(stream) });
            }
            names.push(text);
            names.push(doc.add_object(spec).into());
        }
        let tree = doc.add_object(dictionary! { "Names" => names });
        let catalog = doc.add_object(
            dictionary! { "Type" => "Catalog", "Pages" => pages, "Names" => dictionary! { "EmbeddedFiles" => tree } },
        );
        doc.trailer.set("Root", catalog);
        let mut bytes = Vec::new();
        doc.save_to(&mut bytes)?;
        Ok(bytes)
    }
}

#[cfg(test)]
mod tests {
    use std::error::Error;
    use std::fs;
    use std::path::Path;

    use lopdf::{Stream, dictionary};
    use pdf_attachments::file_name::safe_file_name;
    use pdf_attachments::{AttachmentId, AttachmentIndex};

    use super::test_pdf::{pdf_with, pdf_with_streams};
    use super::{authorize_open, choose, cut_text, extract, save_into};
    use crate::documents::Documents;
    use crate::error::IpcErrorCode;

    type TestResult = Result<(), Box<dyn Error>>;

    /// Os nomes na pasta, em ordem. Sem NTFS, a marca de download vira um arquivo ao lado em
    /// vez de fluxo alternativo, e não conta.
    fn saved_in(folder: &Path) -> Result<Vec<String>, Box<dyn Error>> {
        let mut saved: Vec<String> = fs::read_dir(folder)?
            .map(|entry| entry.map(|e| e.file_name().to_string_lossy().into_owned()))
            .collect::<Result<_, _>>()?;
        saved.retain(|name| !name.ends_with(":Zone.Identifier"));
        saved.sort();
        Ok(saved)
    }

    #[test]
    fn a_long_text_is_cut_between_characters() {
        let cut = |text: &[u8], limit| {
            let mut bytes = text.to_vec();
            cut_text(&mut bytes, limit);
            bytes
        };
        assert_eq!(cut("ação".as_bytes(), 6), "ação".as_bytes(), "o que cabe fica inteiro");
        assert_eq!(cut("ação".as_bytes(), 4), "aç".as_bytes());
        assert_eq!(
            cut(b"a\xe7\xe3o longo", 3),
            b"a\xe7\xe3",
            "em Windows-1252 todo corte é inteiro"
        );
    }

    #[test]
    fn an_extracted_attachment_is_already_checked() -> TestResult {
        let pdf = pdf_with(&[("nota.xml", b"<nota/>")])?;
        let documents = Documents::default();
        let document = documents.open_attachment("a.pdf".to_owned(), 0, AttachmentId::new(0), pdf)?;
        let id = AttachmentId::new(0);
        assert_eq!(document.checked(id), None);
        document.attachments(None)?;
        let (_, extracted) = extract(&document, 0, 1024)?;
        assert_eq!(document.checked(id), Some(extracted.integrity));
        Ok(())
    }

    #[test]
    fn what_runs_code_is_refused_even_when_confirmed() {
        let code = |name: &str, confirmed| {
            authorize_open(&safe_file_name(name), confirmed)
                .err()
                .map(|error| error.code)
        };
        for confirmed in [false, true] {
            assert_eq!(code("a.exe", confirmed), Some(IpcErrorCode::BlockedExecutable));
            assert_eq!(code("a.exe. .", confirmed), Some(IpcErrorCode::BlockedExecutable));
            assert_eq!(code("nota.pdf", confirmed), None);
        }
        assert_eq!(code("fotos.zip", false), Some(IpcErrorCode::ConfirmationRequired));
        assert_eq!(code("fotos.zip", true), None);
    }

    #[test]
    fn saving_all_can_leave_the_blocked_ones_out() -> TestResult {
        let pdf = pdf_with(&[("nota.xml", b"1"), ("atalho.lnk", b"2"), ("fotos.zip", b"3")])?;
        let index = AttachmentIndex::open(&pdf, None)?;
        let folder = tempfile::tempdir()?;
        let (batch, first) = save_into(&index, &pdf, &choose(&index, None)?, folder.path(), false);
        assert_eq!((batch.saved, batch.skipped), (2, 1));
        assert_eq!(
            first,
            Some(folder.path().join("nota.xml")),
            "é por ele que se chega à pasta"
        );
        assert_eq!(saved_in(folder.path())?, ["fotos.zip", "nota.xml"]);
        Ok(())
    }

    #[test]
    fn saving_a_selection_writes_only_what_was_chosen() -> TestResult {
        let pdf = pdf_with(&[("a.txt", b"1"), ("b.txt", b"2"), ("c.txt", b"3")])?;
        let index = AttachmentIndex::open(&pdf, None)?;
        let ids: Vec<u32> = index
            .attachments()
            .filter(|attachment| attachment.name != "b.txt")
            .map(|attachment| attachment.id.get())
            .collect();
        let [first, last] = ids[..] else {
            return Err("eram três anexos".into());
        };
        let chosen = choose(&index, Some(&[last, first, last]))?;
        let names: Vec<&str> = chosen.iter().map(|attachment| attachment.name.as_str()).collect();
        assert_eq!(names, ["a.txt", "c.txt"], "uma vez cada um, na ordem do documento");
        let folder = tempfile::tempdir()?;
        assert_eq!(save_into(&index, &pdf, &chosen, folder.path(), true).0.saved, 2);
        assert_eq!(saved_in(folder.path())?, ["a.txt", "c.txt"]);

        let unknown = choose(&index, Some(&[first, 99])).err().map(|error| error.code);
        assert_eq!(unknown, Some(IpcErrorCode::UnknownAttachment));
        assert!(choose(&index, Some(&[]))?.is_empty(), "nenhum é nenhum, e não todos");
        Ok(())
    }

    #[test]
    fn saving_all_names_the_damaged_ones() -> TestResult {
        let mut damaged = Stream::new(dictionary! {}, b"conteudo que se repete ".repeat(200));
        damaged.compress()?;
        damaged.content.truncate(damaged.content.len() / 2);
        let pdf = pdf_with_streams(vec![
            ("inteiro.txt", Stream::new(dictionary! {}, b"1".to_vec())),
            ("cortado.txt", damaged),
        ])?;
        let index = AttachmentIndex::open(&pdf, None)?;
        let folder = tempfile::tempdir()?;
        let (batch, _) = save_into(&index, &pdf, &choose(&index, None)?, folder.path(), true);
        assert_eq!(batch.saved, 2, "o que se recuperou é gravado");
        assert_eq!(batch.suspect, ["cortado.txt"]);
        Ok(())
    }

    #[test]
    fn saving_all_keeps_hostile_names_inside_the_folder_and_apart() -> TestResult {
        let pdf = pdf_with(&[
            ("..\\..\\fuga.txt", b"1"),
            ("nota.xml", b"2"),
            ("NOTA.xml", b"3"),
            ("CON", b"4"),
        ])?;
        let index = AttachmentIndex::open(&pdf, None)?;
        let parent = tempfile::tempdir()?;
        let folder = parent.path().join("destino");
        fs::create_dir(&folder)?;
        fs::write(folder.join("nota.xml"), b"do usuario")?;

        let (batch, _) = save_into(&index, &pdf, &choose(&index, None)?, &folder, true);
        assert_eq!((batch.saved, batch.skipped, batch.unmarked), (4, 0, 0));
        assert!(batch.failed.is_empty() && batch.suspect.is_empty());

        let saved = saved_in(&folder)?;
        // O NTFS não distingue caixa: `NOTA.xml` colide com o `nota.xml` do usuário, e o (2) já
        // é do lote.
        let upper_case = if cfg!(windows) { "NOTA (3).xml" } else { "NOTA.xml" };
        assert_eq!(saved, [upper_case, "_CON", "fuga.txt", "nota (2).xml", "nota.xml"]);
        assert_eq!(
            fs::read(folder.join("nota.xml"))?,
            b"do usuario",
            "nada que já estava foi sobrescrito"
        );
        assert_eq!(
            fs::read_dir(parent.path())?.count(),
            1,
            "nenhum arquivo escapou da pasta escolhida"
        );
        Ok(())
    }
}
