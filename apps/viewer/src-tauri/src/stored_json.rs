//! Os arquivos JSON que o app guarda para si no diretório de configuração.
//!
//! São do app, mas moram no disco do usuário e podem chegar estragados: gravação interrompida
//! pela energia, edição à mão. Arquivo assim não derruba nada: quem lê segue como se ele não
//! existisse, e o arquivo é posto de lado com o sufixo `.corrupt`, em vez de perdido na próxima
//! gravação.

use std::borrow::Cow;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::fs_ops::write_replacing;

/// Lê `file` e o interpreta com `parse`; `None` se ele não existe, não se lê ou `parse` o
/// recusa.
pub fn read<T>(file: &Path, parse: impl FnOnce(&[u8]) -> Result<T, String>) -> Option<T> {
    let bytes = match fs::read(file) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return None,
        Err(error) => {
            log::warn!("could not read {}: {error}", name_of(file));
            return None;
        }
    };
    parse(&bytes)
        .inspect_err(|reason| {
            log::warn!("setting aside {}: {reason}", name_of(file));
            if let Err(error) = fs::rename(file, set_aside_path(file)) {
                log::warn!("could not set aside {}: {error}", name_of(file));
            }
        })
        .ok()
}

/// Grava `value` em `file`, de uma vez: quem lê vê o conteúdo antigo ou o novo, nunca metade.
///
/// # Errors
///
/// A falha de criar a pasta ou de gravar.
pub fn write(file: &Path, value: &impl Serialize) -> io::Result<()> {
    if let Some(dir) = file.parent() {
        fs::create_dir_all(dir)?;
    }
    let mut bytes = serde_json::to_vec(value).map_err(io::Error::other)?;
    bytes.push(b'\n');
    write_replacing(file, &bytes)
}

/// Apaga `file` e o que tiver sido posto de lado no lugar dele.
///
/// # Errors
///
/// A falha de apagar; o arquivo que não existe não é uma.
pub fn erase(file: &Path) -> io::Result<()> {
    let erase = |path: &Path| match fs::remove_file(path) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    };
    // Os dois, mesmo que um falhe.
    let erased = erase(&set_aside_path(file));
    erase(file).and(erased)
}

/// O nome do arquivo, para o log: a pasta tem o nome da pessoa no meio.
fn name_of(file: &Path) -> Cow<'_, str> {
    file.file_name().unwrap_or_default().to_string_lossy()
}

/// Onde fica o arquivo que não se conseguiu interpretar.
fn set_aside_path(file: &Path) -> PathBuf {
    let mut path = file.as_os_str().to_owned();
    path.push(".corrupt");
    path.into()
}

#[cfg(test)]
mod tests {
    use std::error::Error;
    use std::fs;

    use super::{erase, read, write};

    type TestResult = Result<(), Box<dyn Error>>;

    #[test]
    fn what_is_written_is_read_and_the_folder_is_created() -> TestResult {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("config").join("x.json");
        write(&file, &[1, 2])?;
        assert_eq!(fs::read(&file)?, b"[1,2]\n");
        assert_eq!(read(&file, |bytes| Ok(bytes.len())), Some(6));
        Ok(())
    }

    #[test]
    fn a_missing_file_is_nothing_and_a_refused_one_is_kept_aside() -> TestResult {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("x.json");
        assert_eq!(read(&file, |_| Ok(())), None);

        fs::write(&file, "{")?;
        assert_eq!(read::<()>(&file, |_| Err("não fecha".to_owned())), None);
        assert!(!file.exists());
        assert_eq!(fs::read(dir.path().join("x.json.corrupt"))?, b"{");

        write(&file, &1)?;
        erase(&file)?;
        assert_eq!(fs::read_dir(dir.path())?.count(), 0, "apagar leva os dois");
        erase(&file)?;
        Ok(())
    }
}
