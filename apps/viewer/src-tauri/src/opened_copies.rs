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
//!
//! Na saída, a cópia aberta há pouco também fica ([`OpenedCopies::settled_receipts`]): o
//! programa que vai lê-la pode ainda estar iniciando. Ela sai na próxima partida.

use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Write as _};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use pdf_attachments::file_name::{SafeFileName, safe_file_name};
use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};

use crate::documents::DocumentId;
use crate::fs_ops::{discard_leftovers, remove_internet_mark, write_new};

/// A extensão do recibo: a cópia da pasta `7` tem o recibo `7.json` ao lado da pasta.
const RECEIPT_EXTENSION: &str = "json";

/// Quantos números de pasta tentar. Só as pastas que guardam trabalho da pessoa, ou que
/// outro programa segura, ocupam número de uma sessão para a outra.
const MAX_SLOTS: u32 = 100_000;

/// Quanto um programa pode levar para abrir o arquivo que recebeu: o Office que inicia do zero,
/// num disco lento, passa de um minuto.
const OPENING_TIME: Duration = Duration::from_mins(3);

/// O que o app gravou numa pasta de cópia.
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Receipt {
    name: String,
    sha256: String,
}

/// O anexo, pelo documento e pela posição nele.
pub type AttachmentKey = (DocumentId, u32);

/// Uma cópia desta sessão.
struct Copy {
    path: PathBuf,
    /// Quando ela foi pedida pela última vez.
    asked: Instant,
}

/// As cópias abertas em outros programas.
pub struct OpenedCopies {
    dir: PathBuf,
    current: Mutex<HashMap<AttachmentKey, Copy>>,
}

impl OpenedCopies {
    /// As cópias guardadas em `dir`.
    pub fn new(dir: PathBuf) -> Self {
        Self {
            dir,
            current: Mutex::default(),
        }
    }

    /// Se `path` é de uma destas cópias.
    pub fn contains(&self, path: &Path) -> bool {
        path.starts_with(&self.dir)
    }

    /// Põe em disco a cópia do anexo `key`, marcada como baixada, e devolve onde ela está —
    /// ou nada, se o disco não aceita a marca: sem ela o arquivo não se entrega a outro
    /// programa, e a cópia também não fica à espera de quem a abra.
    ///
    /// O anexo aberto de novo na mesma sessão reusa a cópia, sem regravá-la: se a pessoa
    /// mudou o arquivo, é o dela que reabre.
    ///
    /// # Errors
    ///
    /// A falha de gravar.
    pub fn place(&self, key: AttachmentKey, name: &SafeFileName, bytes: &[u8]) -> io::Result<Option<PathBuf>> {
        let mut current = self.current.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(copy) = current.get_mut(&key).filter(|copy| copy.path.is_file()) {
            copy.asked = Instant::now();
            return Ok(Some(copy.path.clone()));
        }
        fs::create_dir_all(&self.dir)?;
        let receipt = Receipt {
            name: name.as_str().to_owned(),
            sha256: sha256(bytes),
        };
        let folder = self.reserve_folder(&receipt)?;
        let copy = write_new(&folder, name, bytes, &HashSet::new())?;
        if !copy.is_marked {
            discard(&folder.with_extension(RECEIPT_EXTENSION))?;
            return Ok(None);
        }
        set_read_only(&copy.path)?;
        let asked = Instant::now();
        let path = copy.path.clone();
        current.insert(key, Copy { path, asked });
        drop(current);
        Ok(Some(copy.path))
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
                log::warn!("could not list the copies of opened attachments: {error}");
                return Vec::new();
            }
        };
        entries
            .filter_map(|entry| Some(entry.ok()?.path()))
            .filter(|path| path.extension().is_some_and(|ext| ext == RECEIPT_EXTENSION))
            .collect()
    }

    /// Os recibos das cópias que a saída do app pode apagar: todas, menos as que ainda podem
    /// estar abrindo em outro programa.
    pub fn settled_receipts(&self) -> Vec<PathBuf> {
        self.receipts_settled_for(OPENING_TIME)
    }

    fn receipts_settled_for(&self, time: Duration) -> Vec<PathBuf> {
        let opening: HashSet<PathBuf> = self
            .current
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .values()
            .filter(|copy| copy.asked.elapsed() < time)
            .filter_map(|copy| Some(copy.path.parent()?.with_extension(RECEIPT_EXTENSION)))
            .collect();
        let mut receipts = self.receipts();
        receipts.retain(|receipt| !opening.contains(receipt));
        receipts
    }

    /// Apaga as cópias dos recibos dados que continuam como o app as gravou. O arquivo
    /// ainda aberto em outro programa fica para a próxima vez.
    pub fn clean(&self, receipts: &[PathBuf]) {
        for receipt in receipts {
            if let Err(error) = discard(receipt) {
                log::warn!("could not clean the copy of an opened attachment: {error}");
            }
        }
        // Só sai vazia; a que guarda trabalho da pessoa fica.
        let _ = fs::remove_dir(&self.dir);
    }
}

/// Apaga a cópia do recibo, a pasta dela e, sem mais nada na pasta, o próprio recibo.
fn discard(receipt_path: &Path) -> io::Result<()> {
    let receipt: Receipt = serde_json::from_slice(&fs::read(receipt_path)?).map_err(io::Error::other)?;
    if safe_file_name(&receipt.name).as_str() != receipt.name {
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
        Ok(_) => log::info!("keeping the copy of an opened attachment: it was edited"),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }
    discard_leftovers(&folder);
    match fs::remove_dir(&folder) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        // Sobrou algo que não é a cópia; o recibo fica, para a pasta sair quando esvaziar.
        Err(error) if error.kind() == io::ErrorKind::DirectoryNotEmpty => return Ok(()),
        Err(error) => return Err(error),
    }
    fs::remove_file(receipt_path)
}

fn set_read_only(path: &Path) -> io::Result<()> {
    let mut permissions = fs::metadata(path)?.permissions();
    permissions.set_readonly(true);
    fs::set_permissions(path, permissions)
}

/// O SHA-256 de `bytes`, em hexadecimal.
pub fn sha256(bytes: &[u8]) -> String {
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
    use std::time::Duration;

    use pdf_attachments::file_name::safe_file_name;

    use super::{AttachmentKey, OpenedCopies, remove_internet_mark};

    type TestResult = Result<(), Box<dyn Error>>;

    fn copies_in(dir: &Path) -> OpenedCopies {
        OpenedCopies::new(dir.join("opened"))
    }

    /// A cópia do anexo, que o disco do teste aceita marcar.
    fn place(copies: &OpenedCopies, key: AttachmentKey, name: &str, bytes: &[u8]) -> Result<PathBuf, Box<dyn Error>> {
        let placed = copies.place(key, &safe_file_name(name), bytes)?;
        Ok(placed.ok_or("a cópia não foi marcada")?)
    }

    fn clean_all(copies: &OpenedCopies) {
        copies.clean(&copies.receipts());
    }

    /// Muda a cópia como o programa que insiste em salvar nela: o Windows não deixa trocar um
    /// arquivo somente leitura, e ele o apaga para gravar outro no lugar.
    fn edit(path: &Path, bytes: &[u8]) -> io::Result<()> {
        fs::remove_file(path)?;
        fs::write(path, bytes)
    }

    /// O programa comum, que grava ao lado e troca, não passa pela cópia. Fora do Windows quem
    /// manda na troca é a permissão da pasta, e não a do arquivo.
    #[cfg(windows)]
    #[test]
    fn the_copy_cannot_be_replaced_by_the_editor() -> TestResult {
        let dir = tempfile::tempdir()?;
        let path = place(&copies_in(dir.path()), (1, 0), "contrato.docx", b"original")?;
        assert!(crate::fs_ops::write_replacing(&path, b"trabalho").is_err());
        assert_eq!(fs::read(&path)?, b"original");
        Ok(())
    }

    #[test]
    fn the_copy_is_read_only_so_the_editor_asks_where_to_save() -> TestResult {
        let dir = tempfile::tempdir()?;
        let path = place(&copies_in(dir.path()), (1, 0), "contrato.docx", b"original")?;
        assert_eq!(fs::read(&path)?, b"original");
        assert!(fs::metadata(&path)?.permissions().readonly());
        Ok(())
    }

    #[test]
    fn untouched_copies_are_erased_with_their_folder() -> TestResult {
        let dir = tempfile::tempdir()?;
        let copies = copies_in(dir.path());
        place(&copies, (1, 0), "contrato.docx", b"original")?;
        place(&copies, (1, 1), "planilha.xlsx", b"dados")?;
        clean_all(&copies);
        assert_eq!(fs::read_dir(dir.path())?.count(), 0);
        Ok(())
    }

    #[test]
    fn the_copy_just_opened_survives_the_exit_and_goes_on_the_next_start() -> TestResult {
        let dir = tempfile::tempdir()?;
        let copies = copies_in(dir.path());
        let opening = place(&copies, (1, 0), "contrato.docx", b"original")?;
        copies.clean(&copies.settled_receipts());
        assert_eq!(fs::read(&opening)?, b"original", "o Word ainda pode estar iniciando");

        assert_eq!(copies.receipts_settled_for(Duration::ZERO), copies.receipts());
        clean_all(&copies_in(dir.path()));
        assert_eq!(fs::read_dir(dir.path())?.count(), 0);
        Ok(())
    }

    #[test]
    fn a_copy_that_was_being_written_when_the_app_died_goes_too() -> TestResult {
        let dir = tempfile::tempdir()?;
        let copies = copies_in(dir.path());
        let path = place(&copies, (1, 0), "contrato.docx", b"original")?;
        fs::remove_file(&path)?;
        remove_internet_mark(&path);
        fs::write(path.with_file_name(".violeta-1a2b-0.tmp"), b"orig")?;
        clean_all(&copies);
        assert_eq!(fs::read_dir(dir.path())?.count(), 0);
        Ok(())
    }

    #[test]
    fn the_edited_copy_survives_the_exit_and_every_later_start() -> TestResult {
        let dir = tempfile::tempdir()?;
        let copies = copies_in(dir.path());
        let edited = place(&copies, (1, 0), "contrato.docx", b"original")?;
        let untouched = place(&copies, (1, 1), "planilha.xlsx", b"dados")?;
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
        let path = place(&copies, (1, 0), "valores.txt", b"total 100")?;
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
        let path = place(&copies, (1, 0), "contrato.docx", b"original")?;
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
        let edited = place(&first, (1, 0), "contrato.docx", b"original")?;
        edit(&edited, b"trabalho")?;
        clean_all(&first);

        // Mesmo documento e mesmo anexo, com os ids que recomeçam a cada sessão.
        let second = copies_in(dir.path());
        let fresh = place(&second, (1, 0), "contrato.docx", b"original")?;
        assert_ne!(fresh, edited);
        assert_eq!(fs::read(&fresh)?, b"original");
        assert_eq!(fs::read(&edited)?, b"trabalho");
        Ok(())
    }

    #[test]
    fn opening_again_in_the_session_brings_back_the_same_copy() -> TestResult {
        let dir = tempfile::tempdir()?;
        let copies = copies_in(dir.path());
        let path = place(&copies, (1, 0), "contrato.docx", b"original")?;
        edit(&path, b"trabalho")?;
        assert_eq!(place(&copies, (1, 0), "contrato.docx", b"original")?, path);
        assert_eq!(fs::read(&path)?, b"trabalho");

        fs::remove_file(&path)?;
        let again = place(&copies, (1, 0), "contrato.docx", b"original")?;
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
        let ours = place(&copies, (1, 0), "contrato.docx", b"original")?;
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

    /// Fora do NTFS a marca é um arquivo ao lado, de nome mais longo: um nome que cabe no
    /// disco sozinho e não cabe com ela faz o papel do volume que não a guarda.
    #[cfg(not(windows))]
    #[test]
    fn the_copy_that_cannot_be_marked_does_not_stay() -> TestResult {
        let dir = tempfile::tempdir()?;
        let copies = copies_in(dir.path());
        let name = safe_file_name(&format!("{}.txt", "件".repeat(80)));
        assert_eq!(copies.place((1, 0), &name, b"dados")?, None);
        assert_eq!(copies.place((1, 0), &name, b"dados")?, None, "nem da segunda vez");
        assert_eq!(fs::read_dir(dir.path().join("opened"))?.count(), 0);
        Ok(())
    }
}
