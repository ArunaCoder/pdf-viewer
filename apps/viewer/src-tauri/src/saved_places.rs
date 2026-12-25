//! Onde o app gravou o que a pessoa pediu, para o aviso da gravação levar até lá.
//!
//! O webview conhece cada lugar só pelo [`PlaceId`]: o caminho que o aviso mostra é texto, e não
//! serve para pedir nada. Guardam-se só os últimos, que são os dos avisos ainda na tela.

use std::collections::VecDeque;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

use crate::error::{IpcError, IpcErrorCode};

/// Quantos lugares se guardam. A pilha de avisos mostra três.
const MAX_PLACES: usize = 20;

/// Um lugar onde se gravou, nesta sessão.
pub type PlaceId = u64;

/// Os últimos lugares onde se gravou, por id.
#[derive(Default)]
pub struct SavedPlaces(Mutex<Places>);

#[derive(Default)]
struct Places {
    /// Quantos já houve: a conta dá o id do próximo.
    count: PlaceId,
    kept: VecDeque<(PlaceId, PathBuf)>,
}

impl SavedPlaces {
    /// Guarda o arquivo `path`, que se acabou de gravar, e devolve o id dele.
    pub fn add(&self, path: &Path) -> PlaceId {
        let mut places = self.places();
        places.count += 1;
        let id = places.count;
        places.kept.push_back((id, path.to_path_buf()));
        if places.kept.len() > MAX_PLACES {
            places.kept.pop_front();
        }
        drop(places);
        id
    }

    /// O arquivo do lugar `id`, que ainda está onde foi gravado.
    ///
    /// # Errors
    ///
    /// [`IpcErrorCode::UnknownPlace`] se o app já não lembra dele, e a falha de achar o arquivo.
    pub fn find(&self, id: PlaceId) -> Result<PathBuf, IpcError> {
        let known = self
            .places()
            .kept
            .iter()
            .find_map(|(kept, path)| (*kept == id).then(|| path.clone()));
        let path =
            known.ok_or_else(|| IpcError::new(IpcErrorCode::UnknownPlace, format!("there is no saved place {id}")))?;
        fs::metadata(&path).map_err(|error| IpcError::reading(&path, &error))?;
        Ok(path)
    }

    /// Nenhum panic deixa a lista pela metade, e a gravação que deu certo não falha por ela.
    fn places(&self) -> MutexGuard<'_, Places> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[cfg(test)]
mod tests {
    use std::error::Error;
    use std::fs;
    use std::path::Path;

    use super::{MAX_PLACES, SavedPlaces};
    use crate::error::IpcErrorCode;

    type TestResult = Result<(), Box<dyn Error>>;

    #[test]
    fn each_place_is_found_by_its_own_id() -> TestResult {
        let dir = tempfile::tempdir()?;
        let (first, second) = (dir.path().join("a.csv"), dir.path().join("b.csv"));
        fs::write(&first, b"1")?;
        fs::write(&second, b"2")?;
        let places = SavedPlaces::default();
        let ids = (places.add(&first), places.add(&second));
        assert_eq!((places.find(ids.0)?, places.find(ids.1)?), (first, second));
        Ok(())
    }

    #[test]
    fn a_place_that_is_gone_says_why() -> TestResult {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("a.csv");
        fs::write(&path, b"1")?;
        let places = SavedPlaces::default();
        let id = places.add(&path);
        let code = |id| places.find(id).err().map(|error| error.code);
        fs::remove_file(&path)?;
        assert_eq!(code(id), Some(IpcErrorCode::FileNotFound));
        assert_eq!(code(id + 1), Some(IpcErrorCode::UnknownPlace), "id que nunca existiu");
        Ok(())
    }

    #[test]
    fn only_the_last_places_are_kept() -> TestResult {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("a.csv");
        fs::write(&path, b"1")?;
        let places = SavedPlaces::default();
        let oldest = places.add(Path::new("antigo.csv"));
        let last = (0..MAX_PLACES)
            .map(|_| places.add(&path))
            .last()
            .ok_or("nenhum lugar")?;
        assert_eq!(places.find(last)?, path);
        assert_eq!(
            places.find(oldest).err().map(|error| error.code),
            Some(IpcErrorCode::UnknownPlace),
            "o esquecido não leva ao arquivo de outro"
        );
        Ok(())
    }
}
