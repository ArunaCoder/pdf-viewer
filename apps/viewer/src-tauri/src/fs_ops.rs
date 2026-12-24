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
//! O arquivo já nasce marcado: a marca é gravada antes do conteúdo ou, na substituição, antes
//! de ele ganhar o nome final, e em nenhum instante o anexo está pronto sem ela. Volume sem fluxos
//! alternativos (FAT32, exFAT, pendrive) não a aceita; quem grava recebe a notícia e decide —
//! salvar num pendrive é escolha do usuário, e abrir sem a marca não é.

use std::collections::HashSet;
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufRead as _, BufReader, Read as _, Write as _};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use pdf_attachments::file_name::{SafeFileName, unique_file_name};

/// O conteúdo do `Zone.Identifier` de um arquivo vindo da internet.
const ZONE_IDENTIFIER: &[u8] = b"[ZoneTransfer]\r\nZoneId=3\r\n";

/// O maior `Zone.Identifier` que se copia. O do navegador, com os endereços de origem, tem
/// poucas centenas de bytes.
const MAX_MARK_BYTES: u64 = 16 * 1024;

/// Quanto se lê por vez ao comparar um arquivo com o que está na memória.
const COMPARE_BUFFER_BYTES: usize = 256 * 1024;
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
    let temporary = temporary_sibling(path)?;
    create_with(&temporary, bytes, |_| ())?;
    let swapped = before_swap(&temporary).and_then(|()| Ok(rename(&temporary, path)?));
    if swapped.is_err() {
        discard(&temporary);
    }
    swapped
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
        is_marked,
    })
}

/// Grava os bytes de um anexo num arquivo **novo** dentro de `dir`, marcado como vindo da
/// internet, com o nome `name` ou, se ele já existir, `name (2)`, `name (3)`…
///
/// A unicidade é do sistema de arquivos (`create_new`), não de uma consulta prévia: dois
/// arquivos gravados ao mesmo tempo com o mesmo nome não se sobrescrevem. `reserved` são os
/// nomes que o mesmo lote já usou, em minúsculas, porque o NTFS não distingue caixa.
///
/// # Errors
///
/// A falha de criar ou escrever o arquivo.
pub fn write_new(dir: &Path, name: &SafeFileName, bytes: &[u8], reserved: &HashSet<String>) -> io::Result<Downloaded> {
    let mut attempts = 0_u32;
    loop {
        let candidate = unique_file_name(name, |taken| {
            reserved.contains(&taken.to_lowercase()) || fs::symlink_metadata(dir.join(taken)).is_ok()
        });
        let path = dir.join(candidate.as_str());
        match create_with(&path, bytes, mark_from_internet) {
            Ok(is_marked) => return Ok(Downloaded { path, is_marked }),
            // Criado por outro entre a consulta e a criação: consulta de novo.
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists && attempts < 8 => attempts += 1,
            Err(error) => return Err(error),
        }
    }
}

/// Cria o arquivo `path`, que não pode existir, e grava `bytes` nele. `prepare` roda entre as
/// duas coisas, com o arquivo ainda vazio, e o que ela devolve é devolvido. A escrita que
/// falha não deixa o arquivo para trás.
fn create_with<T>(path: &Path, bytes: &[u8], prepare: impl FnOnce(&Path) -> T) -> io::Result<T> {
    let mut file = OpenOptions::new().write(true).create_new(true).open(path)?;
    let prepared = prepare(path);
    let written = file.write_all(bytes).and_then(|()| file.sync_all());
    drop(file);
    if written.is_err() {
        discard(path);
    }
    written.map(|()| prepared)
}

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

/// Renomeia `from` para `to`, por cima do que houver.
///
/// No Windows o `rename` da `std` é `MoveFileExW` com `MOVEFILE_REPLACE_EXISTING`, e a marca
/// vai junto, porque é um fluxo do próprio arquivo. Nos outros sistemas ela é um arquivo ao
/// lado, que se renomeia à parte.
fn rename(from: &Path, to: &Path) -> io::Result<()> {
    fs::rename(from, to)?;
    if cfg!(not(windows)) && mark_stream(from).exists() {
        fs::rename(mark_stream(from), mark_stream(to))?;
    }
    Ok(())
}

/// Apaga um arquivo que não chegou a ficar pronto. A falha de apagar se ignora: o erro que
/// importa é o da escrita.
fn discard(path: &Path) {
    let _ = fs::remove_file(path);
    remove_internet_mark(path);
}

/// Um caminho temporário, ainda inexistente, na mesma pasta de `path` — a mesma pasta é o
/// que torna o `rename` atômico, porque ele não cruza volume.
fn temporary_sibling(path: &Path) -> io::Result<PathBuf> {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let dir = path
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "path has no parent"))?;
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let serial = COUNTER.fetch_add(1, Ordering::Relaxed);
    Ok(dir.join(format!(".{name}.{}.{serial}.tmp", std::process::id())))
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;
    use std::error::Error;
    use std::path::Path;
    use std::{fs, io};

    use pdf_attachments::file_name::safe_file_name;

    use super::{
        carry_internet_mark, has_content, mark_from_internet, mark_stream, replace_with, write_downloaded, write_new,
        write_replacing,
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
