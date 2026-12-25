//! Os comandos do documento: abrir, listar recentes, entregar os bytes, salvar uma cópia.

use std::path::{Path, PathBuf};

use pdf_attachments::file_name::safe_file_name;
use tauri::ipc::Response;
use tauri::{AppHandle, Runtime};
use tauri_plugin_opener::OpenerExt as _;

use super::dto::{DocumentInfo, RangedDocument, RecentDto, RecentStateDto, Reopened, SavedFile, Session};
use super::{blocking, file_dialog, state_of};
use crate::closed_tabs::LeftTab;
use crate::documents::{DocumentId, OpenDocument, Source, display_name};
use crate::error::{IpcError, IpcErrorCode};
use crate::image_file;
use crate::links;
use crate::reading::ReadingView;
use crate::recent::RecentId;
use crate::saved_places::PlaceId;
use crate::saving::copy_unchanged;
use crate::session::Tabs;

/// O seletor nativo de PDFs, com seleção múltipla. Só pede: cada arquivo escolhido chega ao
/// webview quando abre, pelo mesmo caminho do que é arrastado para a janela.
#[tauri::command]
pub async fn pick_documents<R: Runtime>(app: AppHandle<R>) -> Result<(), IpcError> {
    blocking(move || {
        let picked = file_dialog(&app, "Abrir PDF")
            .add_filter("Documentos PDF", &["pdf"])
            .blocking_pick_files();
        let paths: Vec<_> = picked
            .unwrap_or_default()
            .into_iter()
            .filter_map(|path| path.into_path().ok())
            .collect();
        state_of(&app).open_in_background(&app, paths);
        Ok(())
    })
    .await
}

/// A página acabou de subir: o que ela precisa mostrar. Vale para a partida e para a
/// recarga, em que os documentos continuam abertos aqui.
#[tauri::command]
pub async fn start_session<R: Runtime>(app: AppHandle<R>) -> Result<Session, IpcError> {
    blocking(move || state_of(&app).start_session()).await
}

/// Os recentes que ainda não têm aba, do mais novo para o mais antigo. Não confere se os
/// arquivos estão lá: um servidor fora do ar seguraria a lista inteira (vide [`recent_state`]).
#[tauri::command]
pub async fn recent_documents<R: Runtime>(app: AppHandle<R>) -> Result<Vec<RecentDto>, IpcError> {
    blocking(move || {
        let recent = state_of(&app).recent_to_open()?;
        Ok(recent.into_iter().map(RecentDto::from).collect())
    })
    .await
}

/// Se o arquivo do recente está onde estava. Um comando por item, para o que mora num
/// servidor lento não atrasar a resposta dos outros.
#[tauri::command]
pub async fn recent_state<R: Runtime>(recent_id: RecentId, app: AppHandle<R>) -> Result<RecentStateDto, IpcError> {
    blocking(move || Ok(file_state(&recent_path(&app, recent_id)?))).await
}

/// Abre o recente `recent_id`. O que não abre continua na lista: a unidade pode voltar, e
/// quem decide tirar o item é a pessoa ([`remove_recent`]).
#[tauri::command]
pub async fn open_recent<R: Runtime>(recent_id: RecentId, app: AppHandle<R>) -> Result<DocumentInfo, IpcError> {
    blocking(move || state_of(&app).open_path(&app, &recent_path(&app, recent_id)?)).await
}

/// Tira um item da lista de recentes, e com ele o que o app guarda desse documento.
#[tauri::command]
pub async fn remove_recent<R: Runtime>(recent_id: RecentId, app: AppHandle<R>) -> Result<(), IpcError> {
    blocking(move || state_of(&app).forget_recent(recent_id)).await
}

/// Esvazia a lista de recentes, e com ela tudo o que o app guarda sobre a leitura.
#[tauri::command]
pub async fn clear_recent<R: Runtime>(app: AppHandle<R>) -> Result<(), IpcError> {
    blocking(move || state_of(&app).forget_documents()).await
}

/// O caminho do recente. A trava da lista solta antes de alguém ir ao disco com ele.
fn recent_path<R: Runtime>(app: &AppHandle<R>, id: RecentId) -> Result<PathBuf, IpcError> {
    state_of(app)
        .recent()?
        .get(id)
        .map(|entry| entry.path.clone())
        .ok_or_else(|| IpcError::new(IpcErrorCode::UnknownRecent, format!("there is no recent entry {id}")))
}

fn file_state(path: &Path) -> RecentStateDto {
    match std::fs::metadata(path) {
        Ok(_) => RecentStateDto::Available,
        Err(error) => match IpcError::reading(path, &error).code {
            IpcErrorCode::FileNotFound => RecentStateDto::Missing,
            IpcErrorCode::LocationUnavailable => RecentStateDto::Unreachable,
            // Está lá, e o motivo de não abrir só interessa a quem tentar.
            _ => RecentStateDto::Available,
        },
    }
}

/// Os bytes do PDF, em binário — sem a ida e volta por JSON, que triplicaria o tamanho — ou, do
/// que é grande demais para atravessar inteiro, um [`RangedDocument`].
#[tauri::command]
pub async fn document_bytes<R: Runtime>(document_id: DocumentId, app: AppHandle<R>) -> Result<Response, IpcError> {
    blocking(move || {
        let state = state_of(&app);
        let document = state.documents.get(document_id)?;
        state.session()?.loading(document_id);
        if document.is_read_in_ranges() {
            let ranged = serde_json::to_string(&RangedDocument::from(document.as_ref()))
                .map_err(|error| IpcError::internal(format!("describing a document: {error}")))?;
            return Ok(Response::new(ranged));
        }
        Ok(Response::new(document.bytes.to_vec()))
    })
    .await
}

/// Os bytes do PDF de `begin` até antes de `end`. Eles saem da memória, e não do disco: a
/// leitura continua inteira quando o arquivo muda ou a unidade dele sai do ar.
#[tauri::command]
pub async fn document_range<R: Runtime>(
    document_id: DocumentId,
    begin: u64,
    end: u64,
    app: AppHandle<R>,
) -> Result<Response, IpcError> {
    blocking(move || {
        let document = state_of(&app).documents.get(document_id)?;
        Ok(Response::new(document.range(begin, end)?.to_vec()))
    })
    .await
}

/// O seletor nativo da imagem a pôr na página, e os bytes dela, conferidos; nenhum byte se a
/// pessoa desistir.
#[tauri::command]
pub async fn pick_image<R: Runtime>(app: AppHandle<R>) -> Result<Response, IpcError> {
    blocking(move || {
        let picked = file_dialog(&app, "Inserir imagem")
            .add_filter("Imagens", image_file::EXTENSIONS)
            .blocking_pick_file();
        let bytes = match picked.and_then(|path| path.into_path().ok()) {
            Some(path) => image_file::read_image(&path)?,
            None => Vec::new(),
        };
        Ok(Response::new(bytes))
    })
    .await
}

/// O documento apareceu na tela, ou a página mostrou por que não.
#[tauri::command]
pub async fn document_shown<R: Runtime>(document_id: DocumentId, app: AppHandle<R>) -> Result<(), IpcError> {
    blocking(move || {
        state_of(&app).session()?.loaded(document_id);
        Ok(())
    })
    .await
}

/// Guarda como a pessoa está vendo o documento.
#[tauri::command]
pub async fn remember_view<R: Runtime>(
    document_id: DocumentId,
    view: ReadingView,
    app: AppHandle<R>,
) -> Result<(), IpcError> {
    blocking(move || state_of(&app).remember_view(document_id, view)).await
}

/// Guarda quais são as abas, na ordem da tela, e a que está à frente.
#[tauri::command]
pub async fn set_tabs<R: Runtime>(tabs: Tabs, app: AppHandle<R>) -> Result<(), IpcError> {
    blocking(move || state_of(&app).set_tabs(tabs)).await
}

/// A resposta da pessoa às abas de uma sessão que não terminou bem: reabri-las, ou esquecê-las.
#[tauri::command]
pub async fn restore_tabs<R: Runtime>(accepted: bool, app: AppHandle<R>) -> Result<Reopened, IpcError> {
    blocking(move || {
        let state = state_of(&app);
        if accepted {
            state.reopen_offered()
        } else {
            state.refuse_offered()?;
            Ok(Reopened::default())
        }
    })
    .await
}

/// Fecha o documento e libera os bytes dele. `seen` é quantas vezes a página já o recebeu
/// (vide [`crate::documents::Documents::close`]); `tab`, a aba que se foi, se foi ela que fechou.
#[tauri::command]
pub async fn close_document<R: Runtime>(
    document_id: DocumentId,
    seen: u32,
    tab: Option<LeftTab>,
    app: AppHandle<R>,
) -> Result<(), IpcError> {
    blocking(move || state_of(&app).close_document(document_id, seen, tab)).await
}

/// Salva uma cópia do PDF, sem alteração, onde o usuário escolher — o caminho para guardar o
/// PDF que veio de um anexo, que então leva a marca de arquivo baixado como os outros anexos.
#[tauri::command]
pub async fn save_document_copy<R: Runtime>(
    document_id: DocumentId,
    app: AppHandle<R>,
) -> Result<Option<SavedFile>, IpcError> {
    blocking(move || {
        let state = state_of(&app);
        let document = state.documents.get(document_id)?;
        let Some(path) = pick_copy_path(&app, &document) else {
            return Ok(None);
        };
        let writing = state.closing.writing(display_name(&path));
        let original = copy_unchanged(&state.documents, document_id, &path)?;
        writing.done();
        Ok(Some(SavedFile {
            place: state.saved_places.add(&path),
            path: path.display().to_string(),
            original,
        }))
    })
    .await
}

/// O seletor nativo de onde gravar uma cópia do documento; `None` se a pessoa desistir.
pub fn pick_copy_path<R: Runtime>(app: &AppHandle<R>, document: &OpenDocument) -> Option<PathBuf> {
    file_dialog(app, "Salvar cópia do PDF")
        .set_file_name(safe_file_name(&document.name))
        .add_filter("Documento PDF", &["pdf"])
        .blocking_save_file()
        .and_then(|path| path.into_path().ok())
}

/// Mostra o arquivo do documento selecionado no Explorador.
#[tauri::command]
pub async fn show_in_folder<R: Runtime>(document_id: DocumentId, app: AppHandle<R>) -> Result<(), IpcError> {
    blocking(move || {
        let document = state_of(&app).documents.get(document_id)?;
        let Source::File(path) = &document.source else {
            return Err(IpcError::new(
                IpcErrorCode::NotOnDisk,
                "the document came from an attachment",
            ));
        };
        reveal(&app, path)
    })
    .await
}

/// Mostra no Explorador, selecionado, o que se gravou no lugar `place`.
#[tauri::command]
pub async fn show_saved<R: Runtime>(place: PlaceId, app: AppHandle<R>) -> Result<(), IpcError> {
    blocking(move || {
        let path = state_of(&app).saved_places.find(place)?;
        reveal(&app, &path)
    })
    .await
}

fn reveal<R: Runtime>(app: &AppHandle<R>, path: &Path) -> Result<(), IpcError> {
    app.opener()
        .reveal_item_in_dir(path)
        .map_err(|error| IpcError::new(IpcErrorCode::Io, format!("revealing a file: {error}")))
}

/// Abre um link do documento no programa do sistema, depois de a pessoa ver para onde ele leva
/// (vide [`links`]). `label` é o texto do link na página.
#[tauri::command]
pub async fn open_external_link<R: Runtime>(url: String, label: String, app: AppHandle<R>) -> Result<(), IpcError> {
    blocking(move || links::follow(&app, &state_of(&app), &url, &label)).await
}

#[cfg(test)]
mod tests {
    use std::error::Error;
    use std::fs;

    use super::file_state;
    use crate::ipc::dto::RecentStateDto;

    #[test]
    fn a_recent_whose_file_left_is_missing_and_not_unreachable() -> Result<(), Box<dyn Error>> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("a.pdf");
        fs::write(&path, b"%PDF-1.7")?;
        assert_eq!(file_state(&path), RecentStateDto::Available);
        fs::remove_file(&path)?;
        assert_eq!(file_state(&path), RecentStateDto::Missing);
        assert_eq!(
            file_state(&dir.path().join("pasta apagada").join("a.pdf")),
            RecentStateDto::Missing
        );
        Ok(())
    }
}
