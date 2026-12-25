//! Os comandos de extrair páginas e juntar PDFs (vide `crate::assembly`).
//!
//! O arquivo montado chega como corpo binário, como em `ipc::saving`, e os cabeçalhos dizem
//! de onde vieram as páginas.

use tauri::http::{HeaderMap, HeaderName};
use tauri::ipc::{CommandArg, CommandItem, InvokeBody, InvokeError, Response};
use tauri::{AppHandle, Runtime};

use super::dto::{ChosenFile, NewFileDto};
use super::saving::binary_body;
use super::{blocking, file_dialog, state_of};
use crate::assembly::{FileId, NewFile, Origin, check_content, size_of};
use crate::documents::display_name;
use crate::error::IpcError;

/// O cabeçalho com as origens das páginas: `document:<id>` e `file:<id>`, separadas por vírgula.
const ORIGINS_HEADER: HeaderName = HeaderName::from_static("origins");

/// O cabeçalho, opcional, com as páginas extraídas, para o nome sugerido.
const PAGES_HEADER: HeaderName = HeaderName::from_static("pages");

/// O arquivo montado que uma chamada traz.
#[derive(Debug, PartialEq, Eq)]
pub struct AssembledFile {
    origins: Vec<Origin>,
    pages: Option<String>,
    bytes: Vec<u8>,
}

impl AssembledFile {
    fn from_parts(headers: &HeaderMap, body: &InvokeBody) -> Result<Self, IpcError> {
        let text = |name| headers.get(name).and_then(|value| value.to_str().ok());
        let origins = text(ORIGINS_HEADER)
            .and_then(|list| list.split(',').map(origin).collect())
            .ok_or_else(|| IpcError::internal("the call does not say where the pages came from"))?;
        let bytes = binary_body(body).ok_or_else(|| IpcError::internal("the call does not carry a binary body"))?;
        Ok(Self {
            origins,
            pages: text(PAGES_HEADER).map(str::to_owned),
            bytes,
        })
    }
}

fn origin(text: &str) -> Option<Origin> {
    let (kind, id) = text.split_once(':')?;
    let id = id.parse().ok()?;
    match kind {
        "document" => Some(Origin::Document(id)),
        "file" => Some(Origin::File(id)),
        _ => None,
    }
}

impl<'de, R: Runtime> CommandArg<'de, R> for AssembledFile {
    fn from_command(command: CommandItem<'de, R>) -> Result<Self, InvokeError> {
        Self::from_parts(command.message.headers(), command.message.payload()).map_err(InvokeError::from)
    }
}

/// O seletor nativo dos PDFs que a pessoa quer juntar. Não os abre em aba: devolve um id de
/// cada, para [`chosen_file_bytes`].
#[tauri::command]
pub async fn pick_files_to_join<R: Runtime>(app: AppHandle<R>) -> Result<Vec<ChosenFile>, IpcError> {
    blocking(move || {
        let picked = file_dialog(&app, "Adicionar PDFs para juntar")
            .add_filter("Documentos PDF", &["pdf"])
            .blocking_pick_files();
        let files = state_of(&app).chosen_files;
        picked
            .unwrap_or_default()
            .into_iter()
            .filter_map(|path| path.into_path().ok())
            .map(|path| {
                let name = display_name(&path);
                let size = size_of(&path);
                let id = files.add(path)?;
                Ok(ChosenFile { id, name, size })
            })
            .collect()
    })
    .await
}

/// Os bytes de um PDF escolhido para juntar.
#[tauri::command]
pub async fn chosen_file_bytes<R: Runtime>(file_id: FileId, app: AppHandle<R>) -> Result<Response, IpcError> {
    blocking(move || {
        let bytes = state_of(&app).chosen_files.bytes(file_id)?;
        Ok(Response::new(bytes))
    })
    .await
}

/// Grava o arquivo montado onde a pessoa escolher; `None` se ela desistir.
#[tauri::command]
pub async fn save_new_file<R: Runtime>(
    assembled: AssembledFile,
    app: AppHandle<R>,
) -> Result<Option<NewFileDto>, IpcError> {
    blocking(move || {
        let state = state_of(&app);
        let AssembledFile { origins, pages, bytes } = assembled;
        let new = NewFile::from_origins(&state.documents, &state.chosen_files, &origins, pages.as_deref())?;
        // Antes do seletor: recusar depois de a pessoa escolher o lugar a faria escolher à toa.
        check_content(&bytes)?;
        let picked = file_dialog(&app, "Salvar o PDF novo")
            .set_file_name(new.name().as_str())
            .add_filter("Documento PDF", &["pdf"])
            .blocking_save_file();
        let Some(path) = picked.and_then(|path| path.into_path().ok()) else {
            return Ok(None);
        };
        let writing = state.closing.writing(display_name(&path));
        new.write(&state.documents, &path, &bytes)?;
        writing.done();
        log::info!("wrote a new file from {} sources", origins.len());
        Ok(Some(NewFileDto {
            place: state.saved_places.add(&path),
            path: path.display().to_string(),
            id: state.chosen_files.add(path)?,
        }))
    })
    .await
}

/// Abre numa aba o arquivo que [`save_new_file`] gravou.
#[tauri::command]
pub async fn open_new_file<R: Runtime>(file_id: FileId, app: AppHandle<R>) -> Result<(), IpcError> {
    blocking(move || {
        let state = state_of(&app);
        let path = state.chosen_files.path(file_id)?;
        state.open_in_background(&app, vec![path]);
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use tauri::http::{HeaderMap, HeaderValue};
    use tauri::ipc::InvokeBody;

    use super::{AssembledFile, ORIGINS_HEADER, PAGES_HEADER};
    use crate::assembly::Origin;

    fn read(origins: Option<&'static str>, pages: Option<&'static str>) -> Option<AssembledFile> {
        let headers: HeaderMap = [(ORIGINS_HEADER, origins), (PAGES_HEADER, pages)]
            .into_iter()
            .filter_map(|(name, value)| Some((name, HeaderValue::from_static(value?))))
            .collect();
        AssembledFile::from_parts(&headers, &InvokeBody::Raw(vec![37])).ok()
    }

    #[test]
    fn the_call_says_where_the_pages_came_from() {
        assert_eq!(
            read(Some("document:3,file:0"), None),
            Some(AssembledFile {
                origins: vec![Origin::Document(3), Origin::File(0)],
                pages: None,
                bytes: vec![37],
            })
        );
        assert_eq!(
            read(Some("document:1"), Some("1-3")).and_then(|file| file.pages),
            Some("1-3".to_owned())
        );
    }

    #[test]
    fn a_call_with_an_origin_it_does_not_name_is_refused() {
        for origins in [
            None,
            Some(""),
            Some("3"),
            Some("path:3"),
            Some("file:-1"),
            Some("file:1,"),
        ] {
            assert_eq!(read(origins, None), None, "{origins:?}");
        }
    }
}
