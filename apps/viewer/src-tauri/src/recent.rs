//! O histórico de leitura: os PDFs abertos e como cada um foi deixado, em `recent.json` no
//! diretório de configuração.
//!
//! É uma lista só para as duas coisas, e por isso o que sai dela sai por inteiro: tirar um
//! recente, ou limpar a lista, apaga também a posição de leitura. Guarda mais do que mostra —
//! quem lê um processo ao longo de semanas abre muita coisa no meio.
//!
//! O item que não se entende é pulado, e o campo desconhecido, ignorado: a lista de uma versão
//! mais nova continua servindo.

use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

use crate::file_version::same_path;
use crate::reading::ReadingView;
use crate::stored_json;

/// Quantos documentos a lista guarda.
const MAX_ENTRIES: usize = 200;

/// Quantos a tela inicial mostra.
const LISTED: usize = 12;

/// De quanto em quanto tempo a posição de leitura vai ao disco enquanto a pessoa lê; o resto
/// vai quando o documento ou o app fecham.
const SAVE_INTERVAL: Duration = Duration::from_secs(10);

/// Um PDF que foi aberto.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RecentEntry {
    /// Onde o arquivo estava.
    pub path: PathBuf,
    /// O nome com que ele foi exibido.
    pub name: String,
    /// Como ele foi deixado; `None` se nunca chegou a aparecer ou se a pessoa não quer que
    /// isso seja guardado.
    #[serde(default, deserialize_with = "view_or_none", skip_serializing_if = "Option::is_none")]
    pub view: Option<ReadingView>,
}

/// A posição que esta versão não entende não custa o item à lista.
fn view_or_none<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<ReadingView>, D::Error> {
    Ok(serde_json::from_value(Value::deserialize(deserializer)?).ok())
}

#[derive(Serialize)]
struct Stored<'a> {
    entries: Vec<&'a RecentEntry>,
}

#[derive(Deserialize)]
struct Read {
    entries: Vec<Value>,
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
    /// Quando a lista foi gravada, e se mudou desde então.
    saved_at: Option<Instant>,
    unsaved: bool,
}

impl RecentFiles {
    /// A lista guardada em `file`, lida na primeira consulta: o processo que só entrega os
    /// argumentos à janela já aberta e sai não toca no arquivo dela.
    pub const fn new(file: PathBuf) -> Self {
        Self {
            file,
            next_id: 1,
            items: None,
            saved_at: None,
            unsaved: false,
        }
    }

    /// Os recentes que a tela mostra, do mais novo para o mais antigo, sem os de `open`, que já
    /// estão abertos.
    pub fn listed(&mut self, open: &[PathBuf]) -> impl Iterator<Item = &RecentItem> {
        self.loaded()
            .iter()
            .filter(|item| !open.iter().any(|path| same_path(path, &item.entry.path)))
            .take(LISTED)
    }

    /// O recente `id`, se ainda está na lista.
    pub fn get(&mut self, id: RecentId) -> Option<&RecentEntry> {
        self.loaded().iter().find(|item| item.id == id).map(|item| &item.entry)
    }

    /// Como o documento em `path` foi deixado.
    pub fn view(&mut self, path: &Path) -> Option<ReadingView> {
        self.find(path)?.view.clone()
    }

    /// Põe `path` no topo da lista, com a posição que já tinha, e a grava.
    ///
    /// # Errors
    ///
    /// A falha de gravar; a lista em memória já mudou mesmo assim.
    pub fn record(&mut self, path: &Path, name: &str) -> io::Result<()> {
        let id = self.next_id;
        self.next_id += 1;
        let view = self.view(path);
        let items = self.loaded();
        items.retain(|item| !same_path(&item.entry.path, path));
        items.insert(
            0,
            RecentItem {
                id,
                entry: RecentEntry {
                    path: path.to_path_buf(),
                    name: name.to_owned(),
                    view,
                },
            },
        );
        items.truncate(MAX_ENTRIES);
        self.save()
    }

    /// Guarda como o documento em `path` está. Chega a cada pausa da leitura, e só vai ao disco
    /// de vez em quando ([`SAVE_INTERVAL`]); o documento que saiu da lista não volta a ela.
    ///
    /// # Errors
    ///
    /// A falha de gravar.
    pub fn set_view(&mut self, path: &Path, view: ReadingView) -> io::Result<()> {
        let Some(entry) = self.find(path) else {
            return Ok(());
        };
        if entry.view.as_ref() == Some(&view) {
            return Ok(());
        }
        entry.view = Some(view);
        self.unsaved = true;
        if self.saved_at.is_some_and(|at| at.elapsed() < SAVE_INTERVAL) {
            return Ok(());
        }
        self.save()
    }

    /// Esquece a posição de leitura de todos os documentos, e mantém a lista.
    ///
    /// # Errors
    ///
    /// A falha de gravar.
    pub fn clear_views(&mut self) -> io::Result<()> {
        for item in self.loaded() {
            item.entry.view = None;
        }
        self.save()
    }

    /// Grava o que [`Self::set_view`] deixou para depois.
    ///
    /// # Errors
    ///
    /// A falha de gravar.
    pub fn flush(&mut self) -> io::Result<()> {
        if self.unsaved { self.save() } else { Ok(()) }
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

    /// Esvazia a lista e não deixa nada dela no disco.
    ///
    /// # Errors
    ///
    /// A falha de apagar o arquivo.
    pub fn clear(&mut self) -> io::Result<()> {
        self.items = Some(Vec::new());
        self.unsaved = false;
        stored_json::erase(&self.file)
    }

    fn find(&mut self, path: &Path) -> Option<&mut RecentEntry> {
        self.loaded()
            .iter_mut()
            .map(|item| &mut item.entry)
            .find(|entry| same_path(&entry.path, path))
    }

    fn loaded(&mut self) -> &mut Vec<RecentItem> {
        let (file, next_id) = (&self.file, &mut self.next_id);
        self.items.get_or_insert_with(|| {
            stored_json::read(file, parse)
                .unwrap_or_default()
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
        self.loaded();
        let entries = self.items.iter().flatten().map(|item| &item.entry).collect();
        stored_json::write(&self.file, &Stored { entries })?;
        self.saved_at = Some(Instant::now());
        self.unsaved = false;
        Ok(())
    }
}

fn parse(bytes: &[u8]) -> Result<Vec<RecentEntry>, String> {
    let read: Read = serde_json::from_slice(bytes).map_err(|error| error.to_string())?;
    Ok(read
        .entries
        .into_iter()
        .filter_map(|entry| serde_json::from_value(entry).ok())
        .take(MAX_ENTRIES)
        .collect())
}

#[cfg(test)]
mod tests {
    use std::error::Error;
    use std::fs;
    use std::path::Path;

    use serde_json::{Value, json};

    use super::{LISTED, MAX_ENTRIES, RecentFiles};
    use crate::reading::tests::{view_at, view_json};

    type TestResult = Result<(), Box<dyn Error>>;

    fn names(recent: &mut RecentFiles) -> Vec<String> {
        recent.listed(&[]).map(|item| item.entry.name.clone()).collect()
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
    fn the_list_is_capped_and_the_screen_shows_the_newest() -> TestResult {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("recent.json");
        let entries: Vec<Value> = (0..MAX_ENTRIES)
            .map(|n| json!({ "path": format!("C:\\{n}.pdf"), "name": format!("{n}.pdf") }))
            .collect();
        fs::write(&file, json!({ "entries": entries }).to_string())?;
        let mut recent = RecentFiles::new(file.clone());
        recent.record(Path::new("C:\\novo.pdf"), "novo.pdf")?;
        assert_eq!(names(&mut recent).len(), LISTED);
        assert_eq!(names(&mut recent).first().map(String::as_str), Some("novo.pdf"));
        let stored: Value = serde_json::from_slice(&fs::read(&file)?)?;
        assert_eq!(stored["entries"].as_array().map(Vec::len), Some(MAX_ENTRIES));
        Ok(())
    }

    #[test]
    fn an_item_is_removed_by_identity_even_after_the_list_moved() -> TestResult {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("recent.json");
        let mut recent = RecentFiles::new(file.clone());
        recent.record(Path::new("E:\\a.pdf"), "a.pdf")?;
        let a = recent.listed(&[]).next().ok_or("lista vazia")?.id;
        recent.record(Path::new("E:\\b.pdf"), "b.pdf")?;

        assert_eq!(recent.get(a).map(|entry| entry.name.as_str()), Some("a.pdf"));
        recent.remove(a)?;
        assert_eq!(recent.get(a), None);
        assert_eq!(names(&mut recent), ["b.pdf"]);
        assert_eq!(names(&mut RecentFiles::new(file)), ["b.pdf"], "e a remoção persiste");
        Ok(())
    }

    #[test]
    fn a_document_is_found_as_it_was_left() -> TestResult {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("recent.json");
        let mut recent = RecentFiles::new(file.clone());
        let path = Path::new("C:\\a.pdf");
        recent.record(path, "a.pdf")?;
        assert_eq!(recent.view(path), None);
        recent.set_view(path, view_at(20)?)?;
        recent.set_view(path, view_at(21)?)?;
        assert_eq!(
            recent.view(Path::new("c:\\A.PDF")),
            Some(view_at(21)?),
            "a caixa do caminho não separa"
        );
        recent.record(path, "a.pdf")?;
        assert_eq!(recent.view(path), Some(view_at(21)?), "reabrir não a perde");
        assert_eq!(RecentFiles::new(file).view(path), Some(view_at(21)?));
        Ok(())
    }

    #[test]
    fn reading_does_not_write_to_the_disk_at_every_pause() -> TestResult {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("recent.json");
        let mut recent = RecentFiles::new(file.clone());
        let path = Path::new("C:\\a.pdf");
        recent.record(path, "a.pdf")?;
        recent.set_view(path, view_at(2)?)?;
        assert_eq!(RecentFiles::new(file.clone()).view(path), None, "ainda não");
        recent.flush()?;
        assert_eq!(RecentFiles::new(file).view(path), Some(view_at(2)?));
        Ok(())
    }

    #[test]
    fn what_leaves_the_list_leaves_whole_and_does_not_come_back() -> TestResult {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("recent.json");
        fs::write(dir.path().join("recent.json.corrupt"), "C:\\segredo.pdf")?;
        let mut recent = RecentFiles::new(file);
        let path = Path::new("C:\\a.pdf");
        recent.record(path, "a.pdf")?;
        recent.set_view(path, view_at(2)?)?;
        recent.clear()?;
        assert_eq!(
            fs::read_dir(dir.path())?.count(),
            0,
            "nem a lista, nem a que foi posta de lado"
        );

        // O documento continua aberto, e continua dizendo onde está.
        recent.set_view(path, view_at(3)?)?;
        recent.flush()?;
        assert_eq!(names(&mut recent), Vec::<String>::new());
        assert_eq!(fs::read_dir(dir.path())?.count(), 0);
        Ok(())
    }

    #[test]
    fn forgetting_the_positions_keeps_the_list() -> TestResult {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("recent.json");
        let mut recent = RecentFiles::new(file.clone());
        let path = Path::new("C:\\a.pdf");
        recent.record(path, "a.pdf")?;
        recent.set_view(path, view_at(2)?)?;
        recent.clear_views()?;
        let mut reloaded = RecentFiles::new(file);
        assert_eq!(names(&mut reloaded), ["a.pdf"]);
        assert_eq!(reloaded.view(path), None);
        Ok(())
    }

    #[test]
    fn a_corrupt_file_is_set_aside_and_the_list_starts_empty() -> TestResult {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("recent.json");
        fs::write(&file, br#"{"entries":[{"path":"x""#)?;
        let mut recent = RecentFiles::new(file.clone());
        assert_eq!(recent.listed(&[]).count(), 0);
        assert!(
            dir.path().join("recent.json.corrupt").is_file(),
            "o arquivo ruim foi preservado"
        );
        assert!(!file.exists());
        Ok(())
    }

    #[test]
    fn the_list_of_another_version_is_read_as_far_as_it_goes() -> TestResult {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("recent.json");
        // A primeira versão do app gravava assim.
        fs::write(
            &file,
            br#"{"version":1,"entries":[{"path":"C:\\a.pdf","name":"a.pdf"}]}"#,
        )?;
        assert_eq!(names(&mut RecentFiles::new(file.clone())), ["a.pdf"]);

        let newer = json!({ "version": 7, "color": "red", "entries": [
            { "path": "C:\\a.pdf", "name": "a.pdf", "pinned": true, "view": { "page": "vinte" } },
            { "url": "https://exemplo.com.br/b.pdf" },
            { "path": "C:\\c.pdf", "name": "c.pdf", "view": view_json(5) },
        ]});
        fs::write(&file, newer.to_string())?;
        let mut recent = RecentFiles::new(file);
        assert_eq!(names(&mut recent), ["a.pdf", "c.pdf"]);
        assert_eq!(recent.view(Path::new("C:\\a.pdf")), None);
        assert_eq!(recent.view(Path::new("C:\\c.pdf")), Some(view_at(5)?));
        Ok(())
    }

    #[test]
    fn the_form_on_disk_is_stable() -> TestResult {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("recent.json");
        let mut recent = RecentFiles::new(file.clone());
        recent.record(Path::new("C:\\a.pdf"), "a.pdf")?;
        recent.set_view(Path::new("C:\\a.pdf"), view_at(5)?)?;
        recent.record(Path::new("C:\\b.pdf"), "b.pdf")?;
        assert_eq!(
            serde_json::from_slice::<Value>(&fs::read(file)?)?,
            json!({ "entries": [
                { "path": "C:\\b.pdf", "name": "b.pdf" },
                { "path": "C:\\a.pdf", "name": "a.pdf", "view": view_json(5) },
            ]})
        );
        Ok(())
    }
}
