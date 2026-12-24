//! As cópias dos anexos abertos no programa padrão, e a régua de quando o app pode
//! apagá-las.
//!
//! O anexo que se abre no Word ou no Excel precisa existir em disco, e a pasta das cópias é
//! do app: ele a esvazia ao sair e ao iniciar. Só que a pessoa vê um documento comum e pode
//! trabalhar nele. Duas defesas impedem o app de apagar esse trabalho:
//!
//! - **A cópia é somente leitura.** O programa que a abre pede outro lugar na hora de
//!   salvar, e o documento editado nasce na pasta que a pessoa escolheu.
//! - **Só se apaga o que o app gravou e ninguém mudou.** Cada cópia tem um recibo com o
//!   nome e o SHA-256 do que foi gravado. Na limpeza, o arquivo de conteúdo diferente fica,
//!   e também fica o que não tem recibo — o que um "Salvar como" criou ali ao lado.
//!
//! O recibo é gravado antes da cópia e apagado depois da pasta dela. Assim a limpeza que
//! uma queda do app interrompe se completa na próxima partida, e nenhum arquivo sem recibo
//! passa por cópia.

use std::collections::HashMap;
use std::fmt::Write as _;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Write as _};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use pdf_attachments::file_name::safe_file_name;
use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};

use crate::documents::DocumentId;
use crate::fs_ops::{mark_from_internet, remove_internet_mark};

/// A extensão do recibo: a cópia da pasta `7` tem o recibo `7.json` ao lado da pasta.
const RECEIPT_EXTENSION: &str = "json";

/// Quantos números de pasta tentar. Só as pastas que guardam trabalho da pessoa, ou que
/// outro programa segura, ocupam número de uma sessão para a outra.
const MAX_SLOTS: u32 = 100_000;

/// O que o app gravou numa pasta de cópia.
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Receipt {
    name: String,
    sha256: String,
}

/// O anexo, pelo documento e pela posição nele.
pub type AttachmentKey = (DocumentId, u32);

/// As cópias abertas em outros programas.
pub struct OpenedCopies {
    dir: PathBuf,
    /// As cópias desta sessão.
    current: Mutex<HashMap<AttachmentKey, PathBuf>>,
}

impl OpenedCopies {
    /// As cópias guardadas em `dir`.
    pub fn new(dir: PathBuf) -> Self {
        Self {
            dir,
            current: Mutex::default(),
        }
    }

    /// Põe em disco a cópia do anexo `key` e devolve onde ela está.
    ///
    /// O anexo aberto de novo na mesma sessão reusa a cópia, sem regravá-la: se a pessoa
    /// mudou o arquivo, é o dela que reabre.
    ///
    /// # Errors
    ///
    /// A falha de gravar.
    pub fn place(&self, key: AttachmentKey, name: &str, bytes: &[u8]) -> io::Result<PathBuf> {
        let mut current = self.current.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(path) = current.get(&key).filter(|path| path.is_file()) {
            return Ok(path.clone());
        }
        fs::create_dir_all(&self.dir)?;
        let receipt = Receipt {
            name: name.to_owned(),
            sha256: sha256(bytes),
        };
        let path = self.reserve_folder(&receipt)?.join(name);
        write_read_only(&path, bytes)?;
        current.insert(key, path.clone());
        drop(current);
        Ok(path)
    }

    /// Cria uma pasta que nunca foi usada, já com o recibo do que vai nela.
    fn reserve_folder(&self, receipt: &Receipt) -> io::Result<PathBuf> {
        let receipt = serde_json::to_vec(receipt).map_err(io::Error::other)?;
        for slot in 1..=MAX_SLOTS {
            let folder = self.dir.join(slot.to_string());
            let receipt_path = folder.with_extension(RECEIPT_EXTENSION);
            let mut file = match OpenOptions::new().write(true).create_new(true).open(&receipt_path) {
                Ok(file) => file,
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(error) => return Err(error),
            };
            match fs::create_dir(&folder) {
                Ok(()) => {
                    file.write_all(&receipt)?;
                    file.sync_all()?;
                    return Ok(folder);
                }
                // A pasta sem recibo é da pessoa: o número fica com ela.
                Err(error) => {
                    drop(file);
                    let _ = fs::remove_file(&receipt_path);
                    if error.kind() != io::ErrorKind::AlreadyExists {
                        return Err(error);
                    }
                }
            }
        }
        Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            "every opened attachment folder is taken",
        ))
    }

    /// Os recibos das cópias que existem agora.
    pub fn receipts(&self) -> Vec<PathBuf> {
        let entries = match fs::read_dir(&self.dir) {
            Ok(entries) => entries,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Vec::new(),
            Err(error) => {
                log::warn!("could not list {}: {error}", self.dir.display());
                return Vec::new();
            }
        };
        entries
            .filter_map(|entry| Some(entry.ok()?.path()))
            .filter(|path| path.extension().is_some_and(|ext| ext == RECEIPT_EXTENSION))
            .collect()
    }

    /// Apaga as cópias dos recibos dados que continuam como o app as gravou. O arquivo
    /// ainda aberto em outro programa fica para a próxima vez.
    pub fn clean(&self, receipts: &[PathBuf]) {
        for receipt in receipts {
            if let Err(error) = discard(receipt) {
                log::warn!("could not clean the copy of {}: {error}", receipt.display());
            }
        }
        // Só sai vazia; a que guarda trabalho da pessoa fica.
        let _ = fs::remove_dir(&self.dir);
    }
}

/// Apaga a cópia do recibo, a pasta dela e, sem mais nada na pasta, o próprio recibo.
fn discard(receipt_path: &Path) -> io::Result<()> {
    let receipt: Receipt = serde_json::from_slice(&fs::read(receipt_path)?).map_err(io::Error::other)?;
    if safe_file_name(&receipt.name) != receipt.name {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "the receipt does not name a file of its folder",
        ));
    }
    let folder = receipt_path.with_extension("");
    let copy = folder.join(&receipt.name);
    match sha256_of(&copy) {
        Ok(digest) if digest == receipt.sha256 => {
            fs::remove_file(&copy)?;
            remove_internet_mark(&copy);
        }
        Ok(_) => log::info!("keeping {}: it was edited", copy.display()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }
    match fs::remove_dir(&folder) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        // Sobrou algo que não é a cópia; o recibo fica, para a pasta sair quando esvaziar.
        Err(error) if error.kind() == io::ErrorKind::DirectoryNotEmpty => return Ok(()),
        Err(error) => return Err(error),
    }
    fs::remove_file(receipt_path)
}

/// Grava a cópia marcada como baixada e somente leitura. A marca vem antes: ela é um fluxo
/// do próprio arquivo, que o atributo também fecharia.
fn write_read_only(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut file = OpenOptions::new().write(true).create_new(true).open(path)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    drop(file);
    mark_from_internet(path);
    let mut permissions = fs::metadata(path)?.permissions();
    permissions.set_readonly(true);
    fs::set_permissions(path, permissions)
}

fn sha256(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}

/// O SHA-256 do arquivo, lido aos pedaços: o anexo pode ter centenas de megabytes.
fn sha256_of(path: &Path) -> io::Result<String> {
    let mut hasher = Sha256::new();
    io::copy(&mut File::open(path)?, &mut HashWriter(&mut hasher))?;
    Ok(hex(&hasher.finalize()))
}

struct HashWriter<'a>(&'a mut Sha256);

impl io::Write for HashWriter<'_> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.0.update(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn hex(digest: &[u8]) -> String {
    digest.iter().fold(String::new(), |mut text, byte| {
        // Escrever numa `String` não falha.
        let _ = write!(text, "{byte:02x}");
        text
    })
}

#[cfg(test)]
mod tests {
    use std::error::Error;
    use std::fs;
    use std::io;
    use std::path::{Path, PathBuf};

    use super::OpenedCopies;
    use crate::fs_ops::write_replacing;

    type TestResult = Result<(), Box<dyn Error>>;

    fn copies_in(dir: &Path) -> OpenedCopies {
        OpenedCopies::new(dir.join("opened"))
    }

    fn clean_all(copies: &OpenedCopies) {
        copies.clean(&copies.receipts());
    }

    /// Salva por cima da cópia como fazem o Word e o Excel: grava ao lado e troca.
    fn edit(path: &Path, bytes: &[u8]) -> io::Result<()> {
        write_replacing(path, bytes)
    }

    #[test]
    fn the_copy_is_read_only_so_the_editor_asks_where_to_save() -> TestResult {
        let dir = tempfile::tempdir()?;
        let path = copies_in(dir.path()).place((1, 0), "contrato.docx", b"original")?;
        assert_eq!(fs::read(&path)?, b"original");
        assert!(fs::metadata(&path)?.permissions().readonly());
        Ok(())
    }

    #[test]
    fn untouched_copies_are_erased_with_their_folder() -> TestResult {
        let dir = tempfile::tempdir()?;
        let copies = copies_in(dir.path());
        copies.place((1, 0), "contrato.docx", b"original")?;
        copies.place((1, 1), "planilha.xlsx", b"dados")?;
        clean_all(&copies);
        assert_eq!(fs::read_dir(dir.path())?.count(), 0);
        Ok(())
    }

    #[test]
    fn the_edited_copy_survives_the_exit_and_every_later_start() -> TestResult {
        let dir = tempfile::tempdir()?;
        let copies = copies_in(dir.path());
        let edited = copies.place((1, 0), "contrato.docx", b"original")?;
        let untouched = copies.place((1, 1), "planilha.xlsx", b"dados")?;
        edit(&edited, b"original, com a clausula nova")?;

        clean_all(&copies);
        assert!(!untouched.exists(), "o editado não protege os outros");
        for _ in 0..2 {
            clean_all(&copies_in(dir.path()));
            assert_eq!(fs::read(&edited)?, b"original, com a clausula nova");
        }
        Ok(())
    }

    #[test]
    fn an_edit_of_the_same_size_and_date_survives() -> TestResult {
        let dir = tempfile::tempdir()?;
        let copies = copies_in(dir.path());
        let path = copies.place((1, 0), "valores.txt", b"total 100")?;
        let written = fs::metadata(&path)?.modified()?;
        edit(&path, b"total 900")?;
        fs::File::options().write(true).open(&path)?.set_modified(written)?;
        clean_all(&copies);
        assert_eq!(fs::read(&path)?, b"total 900");
        Ok(())
    }

    #[test]
    fn what_was_saved_beside_the_copy_survives() -> TestResult {
        let dir = tempfile::tempdir()?;
        let copies = copies_in(dir.path());
        let path = copies.place((1, 0), "contrato.docx", b"original")?;
        let saved_as = path.with_file_name("contrato revisado.docx");
        fs::write(&saved_as, b"trabalho")?;

        clean_all(&copies);
        assert!(!path.exists());
        assert_eq!(fs::read(&saved_as)?, b"trabalho");

        // A pessoa levou o arquivo dela para outra pasta: a do app some na próxima vez.
        fs::remove_file(&saved_as)?;
        clean_all(&copies);
        assert_eq!(fs::read_dir(dir.path())?.count(), 0);
        Ok(())
    }

    #[test]
    fn a_new_session_never_writes_over_what_the_last_one_kept() -> TestResult {
        let dir = tempfile::tempdir()?;
        let first = copies_in(dir.path());
        let edited = first.place((1, 0), "contrato.docx", b"original")?;
        edit(&edited, b"trabalho")?;
        clean_all(&first);

        // Mesmo documento e mesmo anexo, com os ids que recomeçam a cada sessão.
        let second = copies_in(dir.path());
        let fresh = second.place((1, 0), "contrato.docx", b"original")?;
        assert_ne!(fresh, edited);
        assert_eq!(fs::read(&fresh)?, b"original");
        assert_eq!(fs::read(&edited)?, b"trabalho");
        Ok(())
    }

    #[test]
    fn opening_again_in_the_session_brings_back_the_same_copy() -> TestResult {
        let dir = tempfile::tempdir()?;
        let copies = copies_in(dir.path());
        let path = copies.place((1, 0), "contrato.docx", b"original")?;
        edit(&path, b"trabalho")?;
        assert_eq!(copies.place((1, 0), "contrato.docx", b"original")?, path);
        assert_eq!(fs::read(&path)?, b"trabalho");

        fs::remove_file(&path)?;
        let again = copies.place((1, 0), "contrato.docx", b"original")?;
        assert_eq!(fs::read(again)?, b"original");
        Ok(())
    }

    #[test]
    fn a_file_without_a_receipt_is_never_touched() -> TestResult {
        let dir = tempfile::tempdir()?;
        let opened = dir.path().join("opened");
        let theirs: PathBuf = opened.join("1").join("contrato.docx");
        fs::create_dir_all(opened.join("1"))?;
        fs::write(&theirs, b"trabalho")?;

        let copies = copies_in(dir.path());
        let ours = copies.place((1, 0), "contrato.docx", b"original")?;
        assert_ne!(ours, theirs);
        clean_all(&copies);
        assert!(!ours.exists());
        assert_eq!(fs::read(&theirs)?, b"trabalho");
        Ok(())
    }

    #[test]
    fn a_receipt_cannot_point_outside_its_folder() -> TestResult {
        let dir = tempfile::tempdir()?;
        let outside = dir.path().join("nota.txt");
        fs::write(&outside, b"abc")?;
        let opened = dir.path().join("opened");
        fs::create_dir_all(opened.join("1"))?;
        // O SHA-256 de `abc`: o conteúdo confere, e o nome é que não é o de uma cópia.
        fs::write(
            opened.join("1.json"),
            br#"{"name":"../../nota.txt","sha256":"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"}"#,
        )?;
        clean_all(&copies_in(dir.path()));
        assert_eq!(fs::read(&outside)?, b"abc");
        Ok(())
    }
}
