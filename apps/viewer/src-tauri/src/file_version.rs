//! Que arquivo é este, e em que versão: o que diz se o PDF pedido já está aberto.
//!
//! O texto do caminho não basta. O mesmo arquivo chega por `Z:\contrato.pdf` e por
//! `\\servidor\docs\contrato.pdf`, com outra caixa ou por um atalho de pasta; e o mesmo
//! caminho, regravado por outro programa, já é outro conteúdo. Por isso a comparação é da
//! identidade que o sistema de arquivos dá ao arquivo, com o tamanho e a data dele.
//!
//! Tudo sai do arquivo já aberto e fica guardado com o documento: comparar não volta ao
//! disco, e um documento aberto de um servidor que caiu não atrasa a abertura dos outros.

use std::fs::{File, Metadata};
use std::io;
use std::path::Path;
use std::time::SystemTime;

/// O arquivo e a versão dele no momento em que foi aberto.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileVersion {
    /// O volume e o número do arquivo nele; `None` no sistema de arquivos que não os dá.
    identity: Option<(u64, u64)>,
    /// O tamanho em bytes.
    pub size: u64,
    modified: Option<SystemTime>,
}

impl FileVersion {
    /// A versão de `file`.
    ///
    /// # Errors
    ///
    /// A falha de ler os metadados.
    pub fn of(file: &File) -> io::Result<Self> {
        let metadata = file.metadata()?;
        Ok(Self {
            identity: identity_of(file),
            size: metadata.len(),
            modified: metadata.modified().ok(),
        })
    }

    /// Se `self`, aberto de `path`, e `other`, aberto de `other_path`, são o mesmo arquivo
    /// sem mudança entre as duas aberturas.
    pub fn is_same(&self, path: &Path, other: &Self, other_path: &Path) -> bool {
        let same_file = match (self.identity, other.identity) {
            (Some(a), Some(b)) if a == b => true,
            _ => same_path(path, other_path),
        };
        same_file && self.size == other.size && self.modified == other.modified
    }

    /// Se o arquivo continua como nesta versão, pelo que `metadata` diz dele agora.
    pub fn is_current(&self, metadata: &Metadata) -> bool {
        self.size == metadata.len() && self.modified == metadata.modified().ok()
    }
}

/// Um nome para a versão que `metadata` descreve: muda quando o arquivo é gravado de novo.
pub fn stamp_of(metadata: &Metadata) -> String {
    let modified = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(SystemTime::UNIX_EPOCH).ok())
        .unwrap_or_default();
    format!("{}-{}", metadata.len(), modified.as_nanos())
}

/// Se os dois caminhos são o mesmo texto para o Windows, que não distingue caixa.
pub fn same_path(a: &Path, b: &Path) -> bool {
    a.as_os_str().to_string_lossy().to_lowercase() == b.as_os_str().to_string_lossy().to_lowercase()
}

#[cfg(windows)]
fn identity_of(file: &File) -> Option<(u64, u64)> {
    let information = winapi_util::file::information(file).ok()?;
    // Alguns sistemas de rede e de nuvem não numeram arquivos e devolvem zero em todos.
    let index = Some(information.file_index()).filter(|&index| index != 0)?;
    Some((information.volume_serial_number(), index))
}

#[cfg(not(windows))]
fn identity_of(file: &File) -> Option<(u64, u64)> {
    use std::os::unix::fs::MetadataExt as _;
    let metadata = file.metadata().ok()?;
    Some((metadata.dev(), metadata.ino()))
}

#[cfg(test)]
mod tests {
    use std::error::Error;
    use std::fs::{self, File};
    use std::path::Path;

    use super::{FileVersion, same_path};

    type TestResult = Result<(), Box<dyn Error>>;

    fn version(path: &Path) -> Result<FileVersion, Box<dyn Error>> {
        Ok(FileVersion::of(&File::open(path)?)?)
    }

    #[test]
    fn the_same_file_under_another_name_is_the_same() -> TestResult {
        let dir = tempfile::tempdir()?;
        let (path, alias) = (dir.path().join("contrato.pdf"), dir.path().join("atalho.pdf"));
        fs::write(&path, b"um")?;
        fs::hard_link(&path, &alias)?;
        assert!(version(&path)?.is_same(&path, &version(&alias)?, &alias));
        Ok(())
    }

    #[test]
    fn a_twin_with_the_same_content_is_another_file() -> TestResult {
        let dir = tempfile::tempdir()?;
        let (path, twin) = (dir.path().join("a.pdf"), dir.path().join("b.pdf"));
        fs::write(&path, b"um")?;
        fs::write(&twin, b"um")?;
        let when = fs::metadata(&path)?.modified()?;
        File::options().write(true).open(&twin)?.set_modified(when)?;
        assert!(!version(&path)?.is_same(&path, &version(&twin)?, &twin));
        Ok(())
    }

    #[test]
    fn the_file_written_again_is_another_version() -> TestResult {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("a.pdf");
        fs::write(&path, b"um")?;
        let before = version(&path)?;
        fs::write(&path, b"outro")?;
        assert!(!before.is_same(&path, &version(&path)?, &path));
        Ok(())
    }

    #[test]
    fn without_a_file_number_the_path_decides() {
        let unnumbered = FileVersion {
            identity: None,
            size: 2,
            modified: None,
        };
        let (a, b) = (Path::new("C:\\docs\\a.pdf"), Path::new("C:\\docs\\b.pdf"));
        assert!(unnumbered.is_same(a, &unnumbered, Path::new("c:\\DOCS\\A.pdf")));
        assert!(!unnumbered.is_same(a, &unnumbered, b), "zero em todos não é identidade");
        assert!(same_path(a, a));
    }
}
