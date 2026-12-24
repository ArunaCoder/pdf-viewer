//! Os marcadores de leitura que a pessoa põe nos documentos, guardados em `bookmarks.json` no
//! diretório de configuração. O PDF não muda.
//!
//! O documento é o caminho do arquivo, que só o Rust conhece: o webview fala dele pelo id. A
//! leitura é pelo schema, como nos outros arquivos do app (`stored_json.rs`).

use std::io;
use std::num::NonZeroU32;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::file_version::same_path;
use crate::stored_json;

/// De quantos documentos se guardam marcadores; além disso, saem os mexidos há mais tempo.
const MAX_DOCUMENTS: usize = 200;

/// A versão do schema que este código lê e grava.
const SCHEMA_VERSION: u32 = 1;

/// Uma página marcada.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Bookmark {
    /// A posição da página no documento, a partir de 1. Se ela ainda existe, quem confere é o
    /// webview, que tem o documento aberto.
    pub page: NonZeroU32,
    pub name: BookmarkName,
}

/// O nome que a pessoa deu ao marcador: uma linha só, curta e não vazia.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct BookmarkName(String);

impl BookmarkName {
    /// Em caracteres.
    const MAX: usize = 120;
}

impl TryFrom<String> for BookmarkName {
    type Error = &'static str;

    fn try_from(name: String) -> Result<Self, Self::Error> {
        if name.trim().is_empty() || name.chars().count() > Self::MAX || name.chars().any(char::is_control) {
            return Err("the bookmark name is empty, too long or has control characters");
        }
        Ok(Self(name))
    }
}

impl From<BookmarkName> for String {
    fn from(name: BookmarkName) -> Self {
        name.0
    }
}

/// Os marcadores de um documento: um por página, na ordem delas.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "Vec<Bookmark>", into = "Vec<Bookmark>")]
pub struct BookmarkList(Vec<Bookmark>);

impl BookmarkList {
    const MAX: usize = 500;
}

impl TryFrom<Vec<Bookmark>> for BookmarkList {
    type Error = &'static str;

    fn try_from(bookmarks: Vec<Bookmark>) -> Result<Self, Self::Error> {
        if bookmarks.len() > Self::MAX {
            return Err("there are too many bookmarks");
        }
        if !bookmarks.is_sorted_by(|before, after| before.page < after.page) {
            return Err("the bookmarks are not one per page, in page order");
        }
        Ok(Self(bookmarks))
    }
}

impl From<BookmarkList> for Vec<Bookmark> {
    fn from(list: BookmarkList) -> Self {
        list.0
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    path: PathBuf,
    bookmarks: BookmarkList,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Stored {
    version: u32,
    documents: Vec<Entry>,
}

/// Os marcadores de todos os documentos e o arquivo onde eles persistem.
pub struct BookmarkFile {
    file: PathBuf,
    /// Do mexido por último ao mais antigo; `None` até a primeira consulta.
    documents: Option<Vec<Entry>>,
}

impl BookmarkFile {
    /// Os marcadores guardados em `file`, lido na primeira consulta.
    pub const fn new(file: PathBuf) -> Self {
        Self { file, documents: None }
    }

    /// Os marcadores do documento em `path`.
    pub fn of(&mut self, path: &Path) -> BookmarkList {
        self.loaded()
            .iter()
            .find(|entry| same_path(&entry.path, path))
            .map(|entry| entry.bookmarks.clone())
            .unwrap_or_default()
    }

    /// Quantos marcadores há no documento em `path` ou, sem ele, em todos.
    pub fn count(&mut self, path: Option<&Path>) -> usize {
        match path {
            Some(path) => self.of(path).0.len(),
            None => self.loaded().iter().map(|entry| entry.bookmarks.0.len()).sum(),
        }
    }

    /// Troca os marcadores do documento em `path` pelos de `bookmarks`.
    ///
    /// # Errors
    ///
    /// A falha de gravar; os de memória já mudaram mesmo assim.
    pub fn set(&mut self, path: &Path, bookmarks: BookmarkList) -> io::Result<()> {
        let documents = self.loaded();
        documents.retain(|entry| !same_path(&entry.path, path));
        if !bookmarks.0.is_empty() {
            documents.insert(
                0,
                Entry {
                    path: path.to_path_buf(),
                    bookmarks,
                },
            );
            documents.truncate(MAX_DOCUMENTS);
        }
        self.save()
    }

    /// Apaga os marcadores do documento em `path`, se há.
    ///
    /// # Errors
    ///
    /// A falha de gravar.
    pub fn forget(&mut self, path: &Path) -> io::Result<()> {
        if self.of(path) == BookmarkList::default() {
            return Ok(());
        }
        self.set(path, BookmarkList::default())
    }

    /// Apaga os marcadores de todos os documentos, e não deixa nada deles no disco.
    ///
    /// # Errors
    ///
    /// A falha de apagar o arquivo.
    pub fn clear(&mut self) -> io::Result<()> {
        self.documents = Some(Vec::new());
        stored_json::erase(&self.file)
    }

    fn loaded(&mut self) -> &mut Vec<Entry> {
        let file = &self.file;
        self.documents
            .get_or_insert_with(|| stored_json::read(file, parse).unwrap_or_default())
    }

    fn save(&mut self) -> io::Result<()> {
        let stored = Stored {
            version: SCHEMA_VERSION,
            documents: self.loaded().clone(),
        };
        stored_json::write(&self.file, &stored)
    }
}

fn parse(bytes: &[u8]) -> Result<Vec<Entry>, String> {
    let stored: Stored = serde_json::from_slice(bytes).map_err(|error| error.to_string())?;
    if stored.version != SCHEMA_VERSION {
        return Err(format!("schema version {} is not {SCHEMA_VERSION}", stored.version));
    }
    let mut documents = stored.documents;
    documents.truncate(MAX_DOCUMENTS);
    Ok(documents)
}

#[cfg(test)]
mod tests {
    use std::error::Error;
    use std::fs;
    use std::path::Path;

    use serde_json::{Value, json};

    use super::{BookmarkFile, BookmarkList, MAX_DOCUMENTS};

    type TestResult = Result<(), Box<dyn Error>>;

    fn list(value: Value) -> Result<BookmarkList, serde_json::Error> {
        serde_json::from_value(value)
    }

    #[test]
    fn the_wire_form_is_stable() -> TestResult {
        let wire = json!([{ "page": 2, "name": "Cláusula 3" }, { "page": 9, "name": "Anexo" }]);
        assert_eq!(serde_json::to_value(list(wire.clone())?)?, wire);
        Ok(())
    }

    #[test]
    fn only_one_bookmark_per_page_in_order_and_named_is_accepted() {
        let long = "x".repeat(121);
        for (reason, refused) in [
            ("página zero", json!([{ "page": 0, "name": "a" }])),
            ("sem nome", json!([{ "page": 1, "name": "  " }])),
            ("quebra de linha", json!([{ "page": 1, "name": "a\nb" }])),
            ("nome longo", json!([{ "page": 1, "name": long }])),
            (
                "página repetida",
                json!([{ "page": 1, "name": "a" }, { "page": 1, "name": "b" }]),
            ),
            (
                "fora de ordem",
                json!([{ "page": 2, "name": "a" }, { "page": 1, "name": "b" }]),
            ),
            ("campo a mais", json!([{ "page": 1, "name": "a", "path": "C:\\x" }])),
        ] {
            assert!(list(refused).is_err(), "{reason}");
        }
        let many: Vec<Value> = (1..=501).map(|page| json!({ "page": page, "name": "a" })).collect();
        assert!(list(Value::Array(many)).is_err(), "além do teto");
    }

    #[test]
    fn the_bookmarks_of_each_document_persist_apart() -> TestResult {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("bookmarks.json");
        let (a, b) = (Path::new("C:\\docs\\a.pdf"), Path::new("C:\\docs\\b.pdf"));
        let mut file = BookmarkFile::new(path.clone());
        file.set(a, list(json!([{ "page": 2, "name": "Prazo" }]))?)?;
        file.set(b, list(json!([{ "page": 5, "name": "Valor" }]))?)?;
        assert_eq!(
            fs::read_to_string(&path)?,
            "{\"version\":1,\"documents\":[\
             {\"path\":\"C:\\\\docs\\\\b.pdf\",\"bookmarks\":[{\"page\":5,\"name\":\"Valor\"}]},\
             {\"path\":\"C:\\\\docs\\\\a.pdf\",\"bookmarks\":[{\"page\":2,\"name\":\"Prazo\"}]}]}\n"
        );

        let mut reloaded = BookmarkFile::new(path);
        assert_eq!(
            reloaded.of(Path::new("c:\\DOCS\\A.pdf")),
            list(json!([{ "page": 2, "name": "Prazo" }]))?,
            "o mesmo arquivo em outra caixa"
        );
        assert_eq!(reloaded.of(Path::new("C:\\docs\\c.pdf")), BookmarkList::default());
        Ok(())
    }

    #[test]
    fn forgetting_one_document_keeps_the_others_and_clearing_keeps_none() -> TestResult {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("bookmarks.json");
        let (a, b) = (Path::new("C:\\a.pdf"), Path::new("C:\\b.pdf"));
        let mut file = BookmarkFile::new(path.clone());
        file.forget(a)?;
        file.clear()?;
        assert!(!path.exists(), "sem marcador, não há o que gravar");

        let one = list(json!([{ "page": 1, "name": "x" }]))?;
        file.set(a, one)?;
        file.set(
            b,
            list(json!([{ "page": 1, "name": "x" }, { "page": 2, "name": "y" }]))?,
        )?;
        assert_eq!((file.count(Some(b)), file.count(None)), (2, 3));
        file.forget(a)?;
        let mut reloaded = BookmarkFile::new(path.clone());
        assert_eq!(reloaded.of(a), BookmarkList::default());
        assert_eq!(reloaded.count(Some(b)), 2);

        file.clear()?;
        assert!(!path.exists(), "nem o arquivo fica");
        assert_eq!(BookmarkFile::new(path).of(b), BookmarkList::default());
        Ok(())
    }

    #[test]
    fn the_documents_are_capped_and_the_oldest_leaves() -> TestResult {
        let dir = tempfile::tempdir()?;
        let mut file = BookmarkFile::new(dir.path().join("bookmarks.json"));
        let one = list(json!([{ "page": 1, "name": "x" }]))?;
        for n in 0..=MAX_DOCUMENTS {
            file.set(Path::new(&format!("C:\\{n}.pdf")), one.clone())?;
        }
        assert_eq!(file.of(Path::new("C:\\0.pdf")), BookmarkList::default());
        assert_eq!(file.of(Path::new("C:\\1.pdf")), one);
        Ok(())
    }

    #[test]
    fn a_corrupt_file_is_set_aside_and_there_are_no_bookmarks() -> TestResult {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("bookmarks.json");
        fs::write(
            &path,
            br#"{"version":1,"documents":[{"path":"C:\\a.pdf","bookmarks":[{"page":0,"name":"x"}]}]}"#,
        )?;
        assert_eq!(
            BookmarkFile::new(path.clone()).of(Path::new("C:\\a.pdf")),
            BookmarkList::default()
        );
        assert!(dir.path().join("bookmarks.json.corrupt").is_file());
        Ok(())
    }
}
