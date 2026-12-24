//! As escritas em disco do app: substituição atômica, criação sem sobrescrever e a marca de
//! "veio da internet" nos arquivos extraídos.
//!
//! # A marca da web (Mark of the Web)
//!
//! Todo arquivo que sai de um anexo é marcado com o fluxo alternativo `Zone.Identifier`
//! (`ZoneId=3`, zona da internet), como o navegador faz com um download. É ela que liga as
//! defesas do Windows sobre o arquivo: o Office abre o documento no Modo de Exibição
//! Protegida e com macros bloqueadas, o `SmartScreen` confere o executável. Sem ela, o anexo
//! de um PDF recebido por e-mail chegaria ao disco com a confiança de um arquivo criado
//! pelo próprio usuário — e o PDF é justamente um meio de levar arquivo para dentro da
//! máquina sem passar pelo filtro de anexo do cliente de e-mail.
//!
//! O arquivo ganha a marca antes do nome final, e em nenhum instante o anexo está pronto sem
//! ela. Volume sem fluxos alternativos (FAT32, exFAT, pendrive) não a aceita; quem grava recebe a
//! notícia e decide — salvar num pendrive é escolha do usuário, e abrir sem a marca não é.
//!
//! # O nome final é só do arquivo pronto
//!
//! Tudo é escrito num [`Temporary`], na pasta do destino, e só depois de inteiro no disco vai
//! para o nome que a pessoa escolheu. O app que fecha no meio, a queda de energia e o disco que
//! enche não deixam um pedaço de arquivo com cara de documento, nem estragam o que já havia.
//!
//! # Trocar um arquivo sem perder o que é dele
//!
//! Um arquivo novo que toma o nome de outro nasce com as permissões da pasta e a data de hoje, e
//! um documento que só uma pessoa podia ler passaria a ser lido por todas. Por isso a troca é
//! feita pelo `ReplaceFile` do Windows, que passa ao novo as permissões, a data de criação, a
//! criptografia e os fluxos do antigo ([`swap`]).

use std::collections::{BTreeSet, HashSet};
use std::fs::{self, File, Metadata, OpenOptions};
use std::io::{self, BufRead as _, BufReader, Read as _, Write as _};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};

use pdf_attachments::file_name::{SafeFileName, unique_file_name};

/// O conteúdo do `Zone.Identifier` de um arquivo vindo da internet.
const ZONE_IDENTIFIER: &[u8] = b"[ZoneTransfer]\r\nZoneId=3\r\n";

/// O maior `Zone.Identifier` que se copia. O do navegador, com os endereços de origem, tem
/// poucas centenas de bytes.
const MAX_MARK_BYTES: u64 = 16 * 1024;

/// Quanto se lê por vez ao comparar um arquivo com o que está na memória.
const COMPARE_BUFFER_BYTES: usize = 256 * 1024;

/// O começo do nome dos temporários, que diz a quem achar um de quem ele é.
const TEMPORARY_PREFIX: &str = ".violeta-";
const TEMPORARY_EXTENSION: &str = "tmp";

/// Quantos nomes de temporário tentar: os ocupados são restos de um processo que caiu.
const MAX_TEMPORARY_NAMES: u32 = 1000;

/// Os temporários que ainda não ganharam o nome final nem foram apagados.
static UNFINISHED: Mutex<BTreeSet<PathBuf>> = Mutex::new(BTreeSet::new());

/// Um arquivo que veio de um anexo, já gravado.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Downloaded {
    /// Onde ele ficou.
    pub path: PathBuf,
    /// Se ele leva a marca de "veio da internet" (vide o `//!` do módulo).
    pub is_marked: bool,
}

/// Grava `bytes` em `path`, substituindo o arquivo que houver, sem que um leitor veja o
/// arquivo pela metade: escreve num temporário ao lado e o renomeia por cima.
///
/// # Errors
///
/// A falha de criar, escrever ou renomear o temporário; o temporário não fica para trás.
pub fn write_replacing(path: &Path, bytes: &[u8]) -> io::Result<()> {
    replace_with(path, bytes, |_| Ok(()))
}

/// Como [`write_replacing`], com uma última palavra de `before_swap` — que recebe o
/// temporário já escrito — antes de o arquivo que havia ser trocado. O erro dela desiste da
/// troca.
///
/// # Errors
///
/// A falha de criar, escrever ou renomear o temporário e a de `before_swap`; o temporário
/// não fica para trás.
pub fn replace_with<E: From<io::Error>>(
    path: &Path,
    bytes: &[u8],
    before_swap: impl FnOnce(&Path) -> Result<(), E>,
) -> Result<(), E> {
    let dir = path
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "path has no parent"))?;
    let replaced = fs::metadata(path).ok().filter(Metadata::is_file);
    let temporary = Temporary::write(dir, bytes, replaced.as_ref())?;
    before_swap(&temporary.0)?;
    swap(&temporary.0, path)?;
    carry_mark_beside(&temporary.0, path);
    Ok(())
}

/// Se o conteúdo de `path` é exatamente `expected`.
///
/// # Errors
///
/// A falha de abrir ou ler o arquivo.
pub fn has_content(path: &Path, expected: &[u8]) -> io::Result<bool> {
    let file = File::open(path)?;
    if file.metadata()?.len() != u64::try_from(expected.len()).unwrap_or(u64::MAX) {
        return Ok(false);
    }
    let mut reader = BufReader::with_capacity(COMPARE_BUFFER_BYTES, file);
    let mut expected = expected;
    loop {
        let read = reader.fill_buf()?;
        if read.is_empty() {
            return Ok(expected.is_empty());
        }
        let count = read.len();
        let Some(rest) = expected.strip_prefix(read) else {
            return Ok(false);
        };
        expected = rest;
        reader.consume(count);
    }
}

/// Grava em `path` os bytes de um anexo, marcados como vindos da internet; no mais, como
/// [`write_replacing`].
///
/// # Errors
///
/// As de [`write_replacing`]. A marca que o volume não aceita não é erro: vai em
/// [`Downloaded::is_marked`].
pub fn write_downloaded(path: &Path, bytes: &[u8]) -> io::Result<Downloaded> {
    let mut is_marked = false;
    replace_with(path, bytes, |temporary| -> io::Result<()> {
        is_marked = mark_from_internet(temporary);
        Ok(())
    })?;
    Ok(Downloaded {
        path: path.to_path_buf(),
        is_marked: is_marked && has_mark(path),
    })
}

/// Grava os bytes de um anexo num arquivo **novo** dentro de `dir`, marcado como vindo da
/// internet, com o nome `name` ou, se ele já existir, `name (2)`, `name (3)`…
///
/// A unicidade é do sistema de arquivos ([`Temporary::persist_new`]), não de uma consulta
/// prévia: dois arquivos gravados ao mesmo tempo com o mesmo nome não se sobrescrevem.
/// `reserved` são os nomes que o mesmo lote já usou, em minúsculas, porque o NTFS não
/// distingue caixa.
///
/// # Errors
///
/// A falha de criar ou escrever o arquivo.
pub fn write_new(dir: &Path, name: &SafeFileName, bytes: &[u8], reserved: &HashSet<String>) -> io::Result<Downloaded> {
    let temporary = Temporary::write(dir, bytes, None)?;
    let is_marked = mark_from_internet(&temporary.0);
    let mut attempts = 0_u32;
    loop {
        let candidate = unique_file_name(name, |taken| {
            reserved.contains(&taken.to_lowercase()) || fs::symlink_metadata(dir.join(taken)).is_ok()
        });
        let path = dir.join(candidate.as_str());
        match temporary.persist_new(&path) {
            Ok(()) => {
                let is_marked = is_marked && has_mark(&path);
                return Ok(Downloaded { path, is_marked });
            }
            // Criado por outro entre a consulta e a troca de nome: consulta de novo.
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists && attempts < 8 => attempts += 1,
            Err(error) => return Err(error),
        }
    }
}

/// Um arquivo ainda sem o nome final, que some, com a marca dele, se não chegar a ganhá-lo.
#[derive(Debug)]
struct Temporary(PathBuf);

impl Temporary {
    /// Grava `bytes` num arquivo novo em `dir` — a pasta do destino, porque a troca de nome não
    /// cruza volume. O que vai no lugar de `replaced` nasce já com quem pode ler aquele.
    fn write(dir: &Path, bytes: &[u8], replaced: Option<&Metadata>) -> io::Result<Self> {
        let (temporary, mut file) = Self::create(dir, replaced)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        Ok(temporary)
    }

    fn create(dir: &Path, replaced: Option<&Metadata>) -> io::Result<(Self, File)> {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        restrict(&mut options, replaced);
        let mut attempts = 0_u32;
        loop {
            // Curto, e sem o nome do destino: o que já está no limite do disco não tem como
            // crescer.
            let serial = COUNTER.fetch_add(1, Ordering::Relaxed);
            let path = dir.join(format!(
                "{TEMPORARY_PREFIX}{:x}-{serial:x}.{TEMPORARY_EXTENSION}",
                std::process::id()
            ));
            match options.open(&path) {
                Ok(file) => {
                    unfinished().insert(path.clone());
                    let temporary = Self(path);
                    if let Some(replaced) = replaced.filter(|_| cfg!(unix)) {
                        // O que a máscara de criação do processo tirou em `restrict`.
                        fs::set_permissions(&temporary.0, replaced.permissions())?;
                    }
                    return Ok((temporary, file));
                }
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists && attempts < MAX_TEMPORARY_NAMES => {
                    attempts += 1;
                }
                Err(error) => return Err(error),
            }
        }
    }

    /// Dá ao arquivo o nome `path`, que não pode estar em uso: a recusa é do sistema de
    /// arquivos, no próprio ato.
    fn persist_new(&self, path: &Path) -> io::Result<()> {
        let mut source = tempfile::TempPath::try_from_path(unlimited(&self.0))?;
        // Quem o apaga, se a troca falhar, é o `Drop` daqui.
        source.disable_cleanup(true);
        source.persist_noclobber(unlimited(path)).map_err(|error| error.error)?;
        carry_mark_beside(&self.0, path);
        Ok(())
    }
}

impl Drop for Temporary {
    fn drop(&mut self) {
        // Depois de ele ganhar o nome final, não há mais o que apagar aqui.
        discard(&self.0);
        unfinished().remove(&self.0);
    }
}

/// O conjunto é coerente a cada instrução: a trava envenenada não o estraga.
fn unfinished() -> MutexGuard<'static, BTreeSet<PathBuf>> {
    UNFINISHED.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Apaga os temporários das gravações que a saída do app vai interromper.
pub fn discard_unfinished() {
    for path in unfinished().iter() {
        discard(path);
    }
}

/// Apaga de `dir`, uma pasta que é só do app, os temporários que um processo interrompido deixou.
/// Melhor esforço.
pub fn discard_leftovers(dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for path in entries.filter_map(|entry| Some(entry.ok()?.path())) {
        let is_ours = path
            .file_name()
            .is_some_and(|name| name.to_string_lossy().starts_with(TEMPORARY_PREFIX));
        if is_ours
            && path
                .extension()
                .is_some_and(|extension| extension == TEMPORARY_EXTENSION)
        {
            discard(&path);
        }
    }
}

/// O arquivo novo não fica, nem enquanto é gravado, à vista de quem não lia o que ele troca. No
/// Windows ele nasce com as permissões da pasta e recebe as do antigo na troca ([`swap`]).
#[cfg(unix)]
fn restrict(options: &mut OpenOptions, replaced: Option<&Metadata>) {
    use std::os::unix::fs::{MetadataExt as _, OpenOptionsExt as _};
    if let Some(replaced) = replaced {
        options.mode(replaced.mode() & 0o777);
    }
}

#[cfg(windows)]
const fn restrict(_options: &mut OpenOptions, _replaced: Option<&Metadata>) {}

/// Marca `path` como vindo da internet (vide o `//!` do módulo) e diz se a marca ficou.
pub fn mark_from_internet(path: &Path) -> bool {
    write_mark(path, ZONE_IDENTIFIER)
}

/// Leva a marca de `from`, se ele a tem, para `to`: o arquivo que nasce de um baixado não
/// ganha a confiança que aquele não tinha. Melhor esforço.
pub fn carry_internet_mark(from: &Path, to: &Path) {
    let mut mark = Vec::new();
    // Sem marca, ou num volume que não a guarda, a abertura falha: não há o que levar.
    let read = File::open(mark_stream(from)).and_then(|stream| stream.take(MAX_MARK_BYTES).read_to_end(&mut mark));
    if read.is_ok_and(|size| size > 0) {
        write_mark(to, &mark);
    }
}

fn write_mark(path: &Path, mark: &[u8]) -> bool {
    match fs::write(mark_stream(path), mark) {
        Ok(()) => true,
        Err(error) => {
            log::warn!("could not mark {} as downloaded: {error}", path.display());
            false
        }
    }
}

/// Apaga a marca de um arquivo que já foi apagado. No NTFS ela é um fluxo do próprio arquivo e
/// some com ele; nos outros sistemas é um arquivo ao lado, e ficaria.
pub fn remove_internet_mark(path: &Path) {
    if cfg!(not(windows)) {
        let _ = fs::remove_file(mark_stream(path));
    }
}

/// O fluxo alternativo da marca de `path`.
fn mark_stream(path: &Path) -> PathBuf {
    let mut stream = path.as_os_str().to_owned();
    stream.push(":Zone.Identifier");
    stream.into()
}

/// Se `path` leva alguma marca.
fn has_mark(path: &Path) -> bool {
    File::open(mark_stream(path)).is_ok()
}

/// Leva a marca do temporário para o nome final. No NTFS ela é um fluxo do próprio arquivo e já
/// foi com ele; nos outros sistemas é um arquivo ao lado, que se renomeia à parte — e que pode
/// não caber no limite de nome do disco.
fn carry_mark_beside(temporary: &Path, path: &Path) {
    if cfg!(not(windows))
        && has_mark(temporary)
        && let Err(error) = fs::rename(mark_stream(temporary), mark_stream(path))
    {
        log::warn!("could not keep the download mark of {}: {error}", path.display());
    }
}

/// O original que uma troca interrompida deixou com outro nome, e que não voltou ao dele.
#[derive(Debug, thiserror::Error)]
#[error("the original file was left as {}", .0.display())]
pub struct OriginalSetAside(PathBuf);

/// Põe `temporary` no lugar de `path`, com o que o Windows guarda do arquivo além do conteúdo.
///
/// O `ReplaceFile` troca os nomes em dois passos, e pode parar entre eles. Com um nome reservado
/// para o antigo, ele existe em qualquer ponto disso, e [`finish_swap`] conclui a troca ou a
/// desfaz. Quem diz onde ele parou é o que há na pasta, e não o código do erro
/// (`ERROR_UNABLE_TO_MOVE_REPLACEMENT`, 1176, e `…_2`, 1177), que muda de sentido com o nome
/// reservado. Se nada saiu do lugar — há servidor de arquivos que não aceita o `ReplaceFile` —,
/// vale o `rename`, que troca de uma vez mas não leva nada junto.
#[cfg(windows)]
fn swap(temporary: &Path, path: &Path) -> io::Result<()> {
    use winsafe::co::REPLACEFILE;

    let aside = temporary.with_extension("old");
    let names = [path, temporary, &aside].map(|path| unlimited(path).to_str().map(str::to_owned));
    if let [Some(replaced), Some(replacement), Some(backup)] = names
        && path.exists()
    {
        // Quem pode gravar o arquivo mas não mudar as permissões dele ainda o salva.
        let flags = REPLACEFILE::IGNORE_MERGE_ERRORS | REPLACEFILE::IGNORE_ACL_ERRORS;
        let Err(error) = winsafe::ReplaceFile(&replaced, &replacement, Some(&backup), flags) else {
            forget_original(&aside);
            return Ok(());
        };
        log::warn!("could not replace {} with its attributes: {error}", path.display());
        if aside.exists() && !path.exists() {
            return finish_swap(temporary, &aside, path);
        }
    }
    fs::rename(temporary, path)
}

#[cfg(not(windows))]
fn swap(temporary: &Path, path: &Path) -> io::Result<()> {
    fs::rename(temporary, path)
}

/// Conclui a troca que parou com o original já em `aside` e nada em `path`; se não der, devolve
/// o nome ao original.
///
/// # Errors
///
/// A falha de concluir, com o original de volta ao lugar, ou [`OriginalSetAside`], se nem isso
/// foi possível.
#[cfg(any(windows, test))]
fn finish_swap(temporary: &Path, aside: &Path, path: &Path) -> io::Result<()> {
    let Err(failure) = fs::rename(temporary, path) else {
        forget_original(aside);
        return Ok(());
    };
    match fs::rename(aside, path) {
        Ok(()) => Err(failure),
        Err(error) => {
            log::error!("{} is still named {}: {error}", path.display(), aside.display());
            Err(io::Error::other(OriginalSetAside(aside.to_path_buf())))
        }
    }
}

/// Apaga o original que já foi trocado.
#[cfg(any(windows, test))]
fn forget_original(aside: &Path) {
    if let Err(error) = fs::remove_file(aside) {
        log::warn!("could not erase the replaced file {}: {error}", aside.display());
    }
}

/// `path` sem o limite de 260 caracteres. A `std` o contorna sozinha, e as funções do Windows
/// chamadas por outra crate, não: é a forma que `canonicalize` devolve. O volume que não resolve
/// caminhos fica com o limite.
fn unlimited(path: &Path) -> PathBuf {
    if cfg!(not(windows)) {
        return path.to_path_buf();
    }
    let long = path
        .parent()
        .zip(path.file_name())
        .and_then(|(dir, name)| Some(fs::canonicalize(dir).ok()?.join(name)));
    long.unwrap_or_else(|| path.to_path_buf())
}

/// Apaga um arquivo que não chegou a ficar pronto. A falha de apagar se ignora: o erro que
/// importa é o da escrita.
fn discard(path: &Path) {
    let _ = fs::remove_file(path);
    remove_internet_mark(path);
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;
    use std::error::Error;
    use std::path::Path;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::{fs, io};

    use pdf_attachments::file_name::safe_file_name;

    use super::{
        OriginalSetAside, Temporary, carry_internet_mark, finish_swap, has_content, mark_from_internet, mark_stream,
        replace_with, unfinished, write_downloaded, write_new, write_replacing,
    };

    type TestResult = Result<(), Box<dyn Error>>;

    /// Os nomes na pasta, sem as marcas que fora do NTFS são arquivos ao lado.
    fn names_in(dir: &Path) -> io::Result<Vec<String>> {
        let mut names: Vec<String> = fs::read_dir(dir)?
            .map(|entry| entry.map(|entry| entry.file_name().to_string_lossy().into_owned()))
            .collect::<Result<_, _>>()?;
        names.retain(|name| !name.ends_with(":Zone.Identifier"));
        names.sort();
        Ok(names)
    }

    #[test]
    fn write_replacing_overwrites_and_leaves_no_temporary() -> TestResult {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("copia.pdf");
        fs::write(&path, b"antigo")?;
        write_replacing(&path, b"novo")?;
        assert_eq!(fs::read(&path)?, b"novo");
        assert_eq!(fs::read_dir(dir.path())?.count(), 1, "só o arquivo final fica na pasta");
        Ok(())
    }

    #[test]
    fn has_content_compares_every_byte() -> TestResult {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("grande.pdf");
        // Mais de uma leitura do buffer.
        let content: Vec<u8> = (0..700_000_u32).flat_map(u32::to_le_bytes).collect();
        fs::write(&path, &content)?;
        assert!(has_content(&path, &content)?);
        let mut last_changed = content.clone();
        if let Some(last) = last_changed.last_mut() {
            *last ^= 1;
        }
        assert!(
            !has_content(&path, &last_changed)?,
            "um byte no fim já é outro conteúdo"
        );
        assert!(!has_content(&path, &[content.as_slice(), b"x"].concat())?);
        assert!(has_content(&dir.path().join("sumiu.pdf"), b"").is_err());
        Ok(())
    }

    #[test]
    fn the_downloaded_mark_follows_the_file_that_had_it() -> TestResult {
        let dir = tempfile::tempdir()?;
        let (downloaded, own, copy) = (
            dir.path().join("baixado.pdf"),
            dir.path().join("proprio.pdf"),
            dir.path().join("copia.pdf"),
        );
        for path in [&downloaded, &own, &copy] {
            fs::write(path, b"x")?;
        }
        carry_internet_mark(&own, &copy);
        assert!(
            fs::read(mark_stream(&copy)).is_err(),
            "o arquivo sem marca não a inventa na cópia"
        );
        let mark = b"[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://example.com/a.pdf\r\n";
        fs::write(mark_stream(&downloaded), mark)?;
        carry_internet_mark(&downloaded, &copy);
        assert_eq!(fs::read(mark_stream(&copy))?, mark);
        Ok(())
    }

    #[test]
    fn write_new_never_overwrites_and_respects_the_batch() -> TestResult {
        let dir = tempfile::tempdir()?;
        fs::write(dir.path().join("nota.xml"), b"existente")?;
        let name = safe_file_name("nota.xml");
        let first = write_new(dir.path(), &name, b"um", &HashSet::new())?;
        let second = write_new(dir.path(), &name, b"dois", &HashSet::from(["nota (3).xml".to_owned()]))?;

        assert_eq!(
            fs::read(dir.path().join("nota.xml"))?,
            b"existente",
            "o arquivo que existia ficou"
        );
        assert_eq!(
            names_in(dir.path())?,
            ["nota (2).xml", "nota (4).xml", "nota.xml"],
            "o (3) já é do lote"
        );
        assert_eq!(fs::read(&second.path)?, b"dois");
        assert!(first.is_marked && fs::read_to_string(mark_stream(&first.path))?.contains("ZoneId=3"));
        Ok(())
    }

    #[test]
    fn a_downloaded_file_replaces_the_old_one_with_the_mark() -> TestResult {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("macro.xlsm");
        fs::write(&path, b"antigo")?;
        let downloaded = write_downloaded(&path, b"novo")?;
        assert!(downloaded.is_marked);
        assert_eq!(fs::read(&path)?, b"novo");
        assert!(
            fs::read_to_string(mark_stream(&path))?.contains("ZoneId=3"),
            "a marca acompanha o arquivo até o nome final"
        );
        assert_eq!(names_in(dir.path())?, ["macro.xlsm"], "nenhum temporário fica");
        Ok(())
    }

    #[test]
    fn the_last_step_can_give_up_the_swap() -> TestResult {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("contrato.pdf");
        fs::write(&path, b"antigo")?;
        let mut seen = Vec::new();
        let refused = replace_with(&path, b"novo", |temporary| {
            seen = fs::read(temporary)?;
            Err(io::Error::other("changed on disk"))
        });
        assert!(refused.is_err());
        assert_eq!(seen, b"novo", "ela recebe o temporário já escrito");
        assert_eq!(fs::read(&path)?, b"antigo", "o arquivo que havia fica como estava");
        assert_eq!(names_in(dir.path())?, ["contrato.pdf"], "e o temporário some");
        Ok(())
    }

    /// Quem olha a pasta enquanto o arquivo é gravado vê ou nada ou ele inteiro: fechar o
    /// app no meio não deixa um pedaço com o nome de um documento.
    #[test]
    fn the_final_name_never_holds_an_unfinished_file() -> TestResult {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("grande.bin");
        let bytes = vec![7_u8; 96 * 1024 * 1024];
        let done = AtomicBool::new(false);
        let seen = std::thread::scope(|scope| {
            let watching = scope.spawn(|| {
                let mut seen = HashSet::new();
                while !done.load(Ordering::Relaxed) {
                    if let Ok(metadata) = fs::metadata(&path) {
                        let is_marked = cfg!(not(windows)) || fs::read(mark_stream(&path)).is_ok();
                        seen.insert((metadata.len(), is_marked));
                    }
                }
                seen
            });
            let written = write_new(dir.path(), &safe_file_name("grande.bin"), &bytes, &HashSet::new());
            done.store(true, Ordering::Relaxed);
            written.map(|_| watching.join().unwrap_or_default())
        })?;
        let whole = (u64::try_from(bytes.len())?, true);
        assert!(seen.iter().all(|&state| state == whole), "{seen:?}");
        assert_eq!(names_in(dir.path())?, ["grande.bin"]);
        Ok(())
    }

    #[test]
    fn a_name_as_long_as_the_disk_allows_is_saved() -> TestResult {
        let dir = tempfile::tempdir()?;
        // O limite do NTFS e o do ext4: 255 unidades.
        let name = format!("{}.pdf", "a".repeat(251));
        let path = dir.path().join(&name);
        write_replacing(&path, b"um")?;
        write_replacing(&path, b"dois")?;
        assert_eq!(fs::read(&path)?, b"dois");
        write_downloaded(&path, b"tres")?;
        assert_eq!(fs::read(&path)?, b"tres");
        assert_eq!(names_in(dir.path())?, [name]);
        Ok(())
    }

    #[test]
    fn what_a_dead_process_left_does_not_stop_a_new_file() -> TestResult {
        let dir = tempfile::tempdir()?;
        let (next, _) = Temporary::create(dir.path(), None)?;
        let name = next.0.file_name().ok_or("nome")?.to_string_lossy().into_owned();
        let (before, serial) = name
            .strip_suffix(".tmp")
            .and_then(|name| name.rsplit_once('-'))
            .ok_or("forma do nome")?;
        let serial = u64::from_str_radix(serial, 16)?;
        for later in 1..200 {
            fs::write(dir.path().join(format!("{before}-{:x}.tmp", serial + later)), b"resto")?;
        }
        write_replacing(&dir.path().join("a.pdf"), b"novo")?;
        assert_eq!(fs::read(dir.path().join("a.pdf"))?, b"novo");
        Ok(())
    }

    #[test]
    fn an_abandoned_file_is_erased_and_forgotten() -> TestResult {
        let dir = tempfile::tempdir()?;
        let temporary = Temporary::write(dir.path(), b"parte", None)?;
        mark_from_internet(&temporary.0);
        let path = temporary.0.clone();
        assert!(unfinished().contains(&path), "a saída do app sabe o que apagar");
        drop(temporary);
        assert!(!unfinished().contains(&path));
        assert_eq!(fs::read_dir(dir.path())?.count(), 0);
        Ok(())
    }

    #[test]
    fn a_swap_that_stops_halfway_never_loses_the_original() -> TestResult {
        let dir = tempfile::tempdir()?;
        let [temporary, aside, path] = ["novo.tmp", "novo.old", "contrato.pdf"].map(|name| dir.path().join(name));

        fs::write(&aside, b"antigo")?;
        fs::write(&temporary, b"novo")?;
        finish_swap(&temporary, &aside, &path)?;
        assert_eq!(fs::read(&path)?, b"novo", "a troca se conclui");
        assert_eq!(names_in(dir.path())?, ["contrato.pdf"]);

        fs::rename(&path, &aside)?;
        let failure = finish_swap(&temporary, &aside, &path);
        assert_eq!(failure.map_err(|error| error.kind()), Err(io::ErrorKind::NotFound));
        assert_eq!(fs::read(&path)?, b"novo", "sem o arquivo novo, o original volta");
        assert_eq!(names_in(dir.path())?, ["contrato.pdf"]);

        fs::rename(&path, &aside)?;
        fs::create_dir(&path)?;
        let failure = finish_swap(&temporary, &aside, &path).err().ok_or("sem falha")?;
        assert!(
            failure
                .get_ref()
                .is_some_and(<dyn Error + Send + Sync>::is::<OriginalSetAside>)
        );
        assert_eq!(fs::read(&aside)?, b"novo", "e, se nem isso dá, ele fica onde está");
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn replacing_a_file_keeps_who_can_read_it() -> TestResult {
        use std::os::unix::fs::PermissionsExt as _;

        let dir = tempfile::tempdir()?;
        let path = dir.path().join("sigiloso.pdf");
        fs::write(&path, b"antigo")?;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600))?;
        let mut while_writing = 0;
        replace_with(&path, b"novo", |temporary| -> io::Result<()> {
            while_writing = fs::metadata(temporary)?.permissions().mode() & 0o777;
            Ok(())
        })?;
        assert_eq!(while_writing, 0o600, "nem enquanto se grava outra pessoa o lê");
        assert_eq!(fs::metadata(&path)?.permissions().mode() & 0o777, 0o600);
        Ok(())
    }

    /// O que o Windows guarda do arquivo além do conteúdo continua com ele: quem o pode ler, a
    /// data em que foi criado e os fluxos de outros programas.
    #[cfg(windows)]
    #[test]
    fn replacing_a_file_keeps_what_windows_knows_about_it() -> TestResult {
        use std::os::windows::fs::{FileTimesExt as _, MetadataExt as _};
        use std::process::Command;
        use std::time::{Duration, SystemTime};

        let dir = tempfile::tempdir()?;
        let path = dir.path().join("sigiloso.pdf");
        let note = dir.path().join("sigiloso.pdf:nota");
        fs::write(&path, b"antigo")?;
        fs::write(&note, b"de outro programa")?;
        // Só "Todos", sem herdar nada da pasta: um arquivo novo nela nunca nasce assim.
        let restricted = Command::new("icacls")
            .arg(&path)
            .args(["/inheritance:r", "/grant:r", "*S-1-1-0:F"])
            .output()?;
        assert!(restricted.status.success(), "{restricted:?}");
        let access = || -> io::Result<String> {
            let output = Command::new("icacls").arg(&path).output()?;
            Ok(String::from_utf8_lossy(&output.stdout).into_owned())
        };
        let created = SystemTime::now() - Duration::from_hours(24 * 365);
        fs::File::options()
            .write(true)
            .open(&path)?
            .set_times(fs::FileTimes::new().set_created(created))?;
        let before = (access()?, fs::metadata(&path)?.creation_time());

        write_replacing(&path, b"novo")?;
        assert_eq!(fs::read(&path)?, b"novo");
        assert_eq!((access()?, fs::metadata(&path)?.creation_time()), before);
        assert_eq!(fs::read(&note)?, b"de outro programa");
        assert_eq!(names_in(dir.path())?, ["sigiloso.pdf"], "o antigo não fica ao lado");
        Ok(())
    }

    #[test]
    fn a_failed_write_leaves_nothing_behind() -> TestResult {
        let dir = tempfile::tempdir()?;
        let occupied = dir.path().join("pasta.zip");
        fs::create_dir(&occupied)?;
        fs::write(occupied.join("dentro"), b"x")?;
        assert!(
            write_downloaded(&occupied, b"novo").is_err(),
            "uma pasta não é substituída"
        );
        assert!(!mark_stream(&occupied).exists() || cfg!(windows));
        assert_eq!(names_in(dir.path())?, ["pasta.zip"]);
        Ok(())
    }

    #[test]
    fn the_downloaded_mark_is_written_as_an_alternate_stream() -> TestResult {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("macro.xlsm");
        fs::write(&path, b"x")?;
        assert!(mark_from_internet(&path));
        // O diretório temporário do Windows é NTFS; sem fluxo alternativo o teste não teria
        // o que medir, e a leitura falharia acusando isso.
        assert!(fs::read_to_string(mark_stream(&path))?.contains("ZoneId=3"));
        assert_eq!(fs::read(&path)?, b"x", "o conteúdo principal não muda");
        Ok(())
    }
}
