//! Os comandos do documento: abrir, listar recentes, entregar os bytes, salvar uma cópia.

use std::path::{Path, PathBuf};

use pdf_attachments::file_name::safe_file_name;
use tauri::ipc::Response;
use tauri::{AppHandle, Runtime, Url};
use tauri_plugin_opener::OpenerExt as _;

use super::dto::{DocumentInfo, RecentDto, RecentStateDto, Reopened, SavedFile, Session};
use super::{blocking, file_dialog, state_of};
use crate::documents::{DocumentId, OpenDocument, Source};
use crate::error::{IpcError, IpcErrorCode};
use crate::reading::ReadingView;
use crate::recent::RecentId;
use crate::saving::copy_unchanged;
use crate::session::Tabs;

/// Os esquemas de link que o app entrega ao sistema.
const OPENABLE_SCHEMES: &[&str] = &["http", "https", "mailto"];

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

/// A lista de recentes, do mais novo para o mais antigo. Não confere se os arquivos estão
/// lá: um servidor fora do ar seguraria a lista inteira (vide [`recent_state`]).
#[tauri::command]
pub async fn recent_documents<R: Runtime>(app: AppHandle<R>) -> Result<Vec<RecentDto>, IpcError> {
    blocking(move || {
        let state = state_of(&app);
        let mut recent = state.recent()?;
        Ok(recent
            .listed()
            .map(|item| RecentDto {
                id: item.id,
                name: item.entry.name.clone(),
                folder: item
                    .entry
                    .path
                    .parent()
                    .map(|dir| dir.display().to_string())
                    .unwrap_or_default(),
            })
            .collect())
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

/// Tira um item da lista de recentes.
#[tauri::command]
pub async fn remove_recent<R: Runtime>(recent_id: RecentId, app: AppHandle<R>) -> Result<(), IpcError> {
    blocking(move || {
        state_of(&app)
            .recent()?
            .remove(recent_id)
            .map_err(|error| IpcError::io("saving the recent files list", &error))
    })
    .await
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

/// Os bytes do PDF, em binário — sem a ida e volta por JSON, que triplicaria o tamanho.
#[tauri::command]
pub async fn document_bytes<R: Runtime>(document_id: DocumentId, app: AppHandle<R>) -> Result<Response, IpcError> {
    blocking(move || {
        let state = state_of(&app);
        let document = state.documents.get(document_id)?;
        state.session()?.loading(document_id);
        Ok(Response::new(document.bytes.to_vec()))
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

/// Fecha o documento e libera os bytes dele.
#[tauri::command]
pub async fn close_document<R: Runtime>(document_id: DocumentId, app: AppHandle<R>) -> Result<(), IpcError> {
    blocking(move || {
        let state = state_of(&app);
        state.closing.set_unsaved(document_id, false);
        state.document_closed(document_id)?;
        if state.documents.close(document_id)? {
            log::info!("closed document {document_id}");
        }
        Ok(())
    })
    .await
}

/// Salva uma cópia do PDF, sem alteração, onde o usuário escolher — o caminho para guardar o
/// PDF que veio de um anexo, que então leva a marca de arquivo baixado como os outros anexos.
#[tauri::command]
pub async fn save_document_copy<R: Runtime>(
    document_id: DocumentId,
    app: AppHandle<R>,
) -> Result<Option<SavedFile>, IpcError> {
    blocking(move || {
        let documents = state_of(&app).documents;
        let document = documents.get(document_id)?;
        let Some(path) = pick_copy_path(&app, &document) else {
            return Ok(None);
        };
        copy_unchanged(&documents, &document, &path)?;
        Ok(Some(SavedFile {
            path: path.display().to_string(),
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
        app.opener()
            .reveal_item_in_dir(path)
            .map_err(|error| IpcError::new(IpcErrorCode::Io, format!("revealing {}: {error}", path.display())))
    })
    .await
}

/// Abre um link do documento no programa do sistema, se o esquema for um dos que o app
/// entrega (vide o `//!` de `ipc`).
#[tauri::command]
pub async fn open_external_link<R: Runtime>(url: String, app: AppHandle<R>) -> Result<(), IpcError> {
    blocking(move || {
        let parsed = checked_link(&url)?;
        app.opener()
            .open_url(parsed.as_str(), None::<&str>)
            .map_err(|error| IpcError::new(IpcErrorCode::Io, format!("opening a link: {error}")))
    })
    .await
}

/// O link, se for de esquema que o app abre fora dele.
fn checked_link(url: &str) -> Result<Url, IpcError> {
    let unsupported = || {
        IpcError::new(
            IpcErrorCode::UnsupportedLink,
            "the link scheme is not opened outside the app",
        )
    };
    let parsed = Url::parse(url.trim()).map_err(|_| unsupported())?;
    if OPENABLE_SCHEMES.contains(&parsed.scheme()) {
        Ok(parsed)
    } else {
        Err(unsupported())
    }
}

#[cfg(test)]
mod tests {
    use std::assert_matches;
    use std::error::Error;
    use std::fs;

    use super::{checked_link, file_state};
    use crate::error::IpcErrorCode;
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

    #[test]
    fn only_web_and_mail_links_leave_the_app() {
        for url in [
            "https://example.com/a?b=1",
            "http://example.com",
            "mailto:ana@example.com",
            "  HTTPS://EXAMPLE.COM ",
        ] {
            assert!(checked_link(url).is_ok(), "{url} abre");
        }
        for url in [
            "file:///C:/Windows/System32/calc.exe",
            "ms-msdt:/id PCWDiagnostic",
            "search-ms:query=x",
            "javascript:alert(1)",
            "\\\\servidor\\share\\x.exe",
            "",
        ] {
            assert_matches!(checked_link(url), Err(error) if error.code == IpcErrorCode::UnsupportedLink, "{url} não abre");
        }
    }
}
