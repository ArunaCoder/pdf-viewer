//! Os PDFs abertos recentemente, guardados em `recent.json` no diretório de configuração.
//!
//! O arquivo é do app, mas mora no disco do usuário e pode chegar corrompido (gravação
//! interrompida pela energia, edição à mão). A leitura é pelo schema: arquivo que não o
//! cumpre não derruba o app — vira lista vazia, e o arquivo ruim é preservado ao lado com
//! sufixo `.corrupt` em vez de sobrescrito na próxima gravação.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::file_version::same_path;
use crate::fs_ops::write_replacing;

/// Quantos recentes a lista guarda.
const MAX_ENTRIES: usize = 12;

/// A versão do schema que este código lê e grava.
const SCHEMA_VERSION: u32 = 1;

/// Um PDF aberto recentemente.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RecentEntry {
    /// Onde o arquivo estava.
    pub path: PathBuf,
    /// O nome com que ele foi exibido.
    pub name: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Stored {
    version: u32,
    entries: Vec<RecentEntry>,
}

/// A identidade de um recente nesta sessão do app. Não vai para o disco: é como o webview
/// nomeia o item sem conhecer o caminho, e sem errar de item se a lista mudar entre ele
/// desenhar e a pessoa clicar.
pub type RecentId = u64;

/// Um item da lista em memória.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecentItem {
    /// A identidade nesta sessão.
    pub id: RecentId,
    /// O que persiste.
    pub entry: RecentEntry,
}

/// A lista de recentes e o arquivo onde ela persiste.
pub struct RecentFiles {
    file: PathBuf,
    next_id: RecentId,
    /// `None` até a primeira consulta.
    items: Option<Vec<RecentItem>>,
}

impl RecentFiles {
    /// A lista guardada em `file`, lida na primeira consulta: o processo que só entrega os
    /// argumentos à janela já aberta e sai não toca no arquivo dela.
    pub const fn new(file: PathBuf) -> Self {
        Self {
            file,
            next_id: 1,
            items: None,
        }
    }

    /// Os recentes, do mais novo para o mais antigo.
    pub fn items(&mut self) -> &[RecentItem] {
        self.loaded()
    }

    /// O recente `id`, se ainda está na lista.
    pub fn get(&mut self, id: RecentId) -> Option<&RecentEntry> {
        self.loaded().iter().find(|item| item.id == id).map(|item| &item.entry)
    }

    /// Põe `path` no topo da lista e a grava.
    ///
    /// # Errors
    ///
    /// A falha de gravar; a lista em memória já mudou mesmo assim.
    pub fn record(&mut self, path: &Path, name: &str) -> io::Result<()> {
        let id = self.next_id;
        self.next_id += 1;
        let items = self.loaded();
        items.retain(|item| !same_path(&item.entry.path, path));
        items.insert(
            0,
            RecentItem {
                id,
                entry: RecentEntry {
                    path: path.to_path_buf(),
                    name: name.to_owned(),
                },
            },
        );
        items.truncate(MAX_ENTRIES);
        self.save()
    }

    /// Tira o recente `id` da lista. O que já não está nela não é erro.
    ///
    /// # Errors
    ///
    /// A falha de gravar.
    pub fn remove(&mut self, id: RecentId) -> io::Result<()> {
        self.loaded().retain(|item| item.id != id);
        self.save()
    }

    /// Esvazia a lista.
    ///
    /// # Errors
    ///
    /// A falha de gravar.
    pub fn clear(&mut self) -> io::Result<()> {
        self.items = Some(Vec::new());
        self.save()
    }

    fn loaded(&mut self) -> &mut Vec<RecentItem> {
        let (file, next_id) = (&self.file, &mut self.next_id);
        self.items.get_or_insert_with(|| {
            read(file)
                .into_iter()
                .map(|entry| {
                    let id = *next_id;
                    *next_id += 1;
                    RecentItem { id, entry }
                })
                .collect()
        })
    }

    fn save(&mut self) -> io::Result<()> {
        let entries = self.loaded().iter().map(|item| item.entry.clone()).collect();
        if let Some(dir) = self.file.parent() {
            fs::create_dir_all(dir)?;
        }
        let stored = Stored {
            version: SCHEMA_VERSION,
            entries,
        };
        let mut bytes = serde_json::to_vec(&stored).map_err(io::Error::other)?;
        bytes.push(b'\n');
        write_replacing(&self.file, &bytes)
    }
}

/// Lê a lista de `file`; ausente ou inválido, ela começa vazia.
fn read(file: &Path) -> Vec<RecentEntry> {
    match fs::read(file) {
        Ok(bytes) => parse(&bytes).unwrap_or_else(|reason| {
            log::warn!("discarding the recent files list {}: {reason}", file.display());
            preserve_corrupt(file);
            Vec::new()
        }),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Vec::new(),
        Err(error) => {
            log::warn!("could not read the recent files list {}: {error}", file.display());
            Vec::new()
        }
    }
}

fn parse(bytes: &[u8]) -> Result<Vec<RecentEntry>, String> {
    let stored: Stored = serde_json::from_slice(bytes).map_err(|error| error.to_string())?;
    if stored.version != SCHEMA_VERSION {
        return Err(format!("schema version {} is not {SCHEMA_VERSION}", stored.version));
    }
    let mut entries = stored.entries;
    entries.truncate(MAX_ENTRIES);
    Ok(entries)
}

fn preserve_corrupt(file: &Path) {
    let mut corrupt = file.as_os_str().to_owned();
    corrupt.push(".corrupt");
    if let Err(error) = fs::rename(file, &corrupt) {
        log::warn!("could not set aside the corrupt list {}: {error}", file.display());
    }
}

#[cfg(test)]
mod tests {
    use std::error::Error;
    use std::fs;
    use std::path::Path;

    use super::{MAX_ENTRIES, RecentFiles};

    type TestResult = Result<(), Box<dyn Error>>;

    fn names(recent: &mut RecentFiles) -> Vec<String> {
        recent.items().iter().map(|item| item.entry.name.clone()).collect()
    }

    #[test]
    fn recording_moves_to_the_top_without_duplicates_and_persists() -> TestResult {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("config").join("recent.json");
        let mut recent = RecentFiles::new(file.clone());
        recent.record(Path::new("C:\\docs\\a.pdf"), "a.pdf")?;
        recent.record(Path::new("C:\\docs\\b.pdf"), "b.pdf")?;
        recent.record(Path::new("c:\\DOCS\\A.pdf"), "A.pdf")?;
        assert_eq!(
            names(&mut recent),
            ["A.pdf", "b.pdf"],
            "o mesmo arquivo em outra caixa sobe, não duplica"
        );

        let mut reloaded = RecentFiles::new(file);
        assert_eq!(names(&mut reloaded), ["A.pdf", "b.pdf"]);
        Ok(())
    }

    #[test]
    fn the_list_is_capped() -> TestResult {
        let dir = tempfile::tempdir()?;
        let mut recent = RecentFiles::new(dir.path().join("recent.json"));
        for n in 0..MAX_ENTRIES + 5 {
            recent.record(Path::new(&format!("C:\\{n}.pdf")), &format!("{n}.pdf"))?;
        }
        assert_eq!(recent.items().len(), MAX_ENTRIES);
        assert_eq!(names(&mut recent).first().map(String::as_str), Some("16.pdf"));
        Ok(())
    }

    #[test]
    fn an_item_is_removed_by_identity_even_after_the_list_moved() -> TestResult {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("recent.json");
        let mut recent = RecentFiles::new(file.clone());
        recent.record(Path::new("E:\\a.pdf"), "a.pdf")?;
        let a = recent.items().first().ok_or("lista vazia")?.id;
        recent.record(Path::new("E:\\b.pdf"), "b.pdf")?;

        assert_eq!(recent.get(a).map(|entry| entry.name.as_str()), Some("a.pdf"));
        recent.remove(a)?;
        assert_eq!(recent.get(a), None);
        assert_eq!(names(&mut recent), ["b.pdf"]);
        assert_eq!(names(&mut RecentFiles::new(file)), ["b.pdf"], "e a remoção persiste");
        Ok(())
    }

    #[test]
    fn a_corrupt_file_is_set_aside_and_the_list_starts_empty() -> TestResult {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("recent.json");
        fs::write(
            &file,
            br#"{"version":1,"entries":[{"path":"x","name":"x","extra":true}]}"#,
        )?;
        let mut recent = RecentFiles::new(file.clone());
        assert!(recent.items().is_empty());
        assert!(
            dir.path().join("recent.json.corrupt").is_file(),
            "o arquivo ruim foi preservado"
        );
        assert!(!file.exists());
        Ok(())
    }

    #[test]
    fn another_schema_version_is_not_read() -> TestResult {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("recent.json");
        fs::write(&file, br#"{"version":2,"entries":[]}"#)?;
        assert!(RecentFiles::new(file).items().is_empty());
        Ok(())
    }

    #[test]
    fn the_wire_form_on_disk_is_stable() -> TestResult {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("recent.json");
        let mut recent = RecentFiles::new(file.clone());
        recent.record(Path::new("C:\\a.pdf"), "a.pdf")?;
        assert_eq!(
            fs::read_to_string(file)?,
            "{\"version\":1,\"entries\":[{\"path\":\"C:\\\\a.pdf\",\"name\":\"a.pdf\"}]}\n"
        );
        Ok(())
    }
}
