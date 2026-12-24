//! O portfólio: o PDF que é uma pasta de arquivos com uma capa (`/Collection`, ISO 32000-2
//! §12.3.5), e a forma como o documento pede para os anexos serem mostrados.

use std::collections::{HashMap, HashSet};

use lopdf::{Dictionary, Object, ObjectId};

use crate::collect::resolve_dict;
use crate::reader::Reader;

/// O teto de pastas lidas, e o de níveis delas. Um portfólio real tem poucas dezenas; a
/// árvore de pastas é uma lista encadeada de referências, e nada a impede de não acabar.
const MAX_FOLDERS: usize = 1_000;
const MAX_FOLDER_DEPTH: usize = 32;

/// O que o catálogo diz do portfólio e da abertura do painel de anexos.
#[derive(Default)]
pub struct Portfolio {
    pub is_declared: bool,
    pub opens_panel: bool,
    /// A chave, na árvore de nomes, do arquivo que o portfólio mostra primeiro.
    pub initial_key: Option<String>,
    folders: HashMap<u32, Vec<String>>,
}

impl Portfolio {
    /// Lê o portfólio do documento; o de um PDF comum só diz se o painel abre sozinho.
    pub fn read(reader: &Reader<'_>) -> Self {
        let Ok(catalog) = reader.document.catalog() else {
            return Self::default();
        };
        let asks_for_panel = is_name(reader, catalog, b"PageMode", b"UseAttachments");
        let Some(collection) = resolve_dict(reader.document, catalog.get(b"Collection").ok()) else {
            return Self {
                opens_panel: asks_for_panel,
                ..Self::default()
            };
        };
        Self {
            is_declared: true,
            opens_panel: asks_for_panel || !is_name(reader, collection, b"View", b"H"),
            initial_key: collection.get(b"D").ok().and_then(|key| reader.text(key)),
            folders: read_folders(reader, collection),
        }
    }

    /// A pasta e o nome que a chave da árvore de nomes representa. Num portfólio com pastas,
    /// a chave começa pelo número da pasta: `<3>contrato.pdf`.
    pub fn split_key<'a>(&self, key: &'a str) -> (&[String], &'a str) {
        let folder = key
            .strip_prefix('<')
            .and_then(|rest| rest.split_once('>'))
            .and_then(|(id, name)| Some((self.folders.get(&id.parse().ok()?)?, name)));
        folder.map_or((&[], key), |(folder, name)| (folder.as_slice(), name))
    }
}

/// O caminho de cada pasta, pelo número dela. A raiz é o portfólio em si, e tem caminho
/// vazio.
fn read_folders(reader: &Reader<'_>, collection: &Dictionary) -> HashMap<u32, Vec<String>> {
    let mut folders = HashMap::new();
    let mut visited: HashSet<ObjectId> = HashSet::new();
    let mut pending: Vec<(&Object, Vec<String>)> = collection
        .get(b"Folders")
        .ok()
        .map(|root| (root, Vec::new()))
        .into_iter()
        .collect();
    while let Some((folder, parent)) = pending.pop() {
        let Some((Some(id), Object::Dictionary(folder))) = reader.document.dereference(folder).ok() else {
            continue;
        };
        if visited.len() >= MAX_FOLDERS || reader.is_exhausted() {
            break;
        }
        if !visited.insert(id) {
            continue;
        }
        let is_root = visited.len() == 1;
        let mut path = parent.clone();
        if !is_root {
            path.extend(folder.get(b"Name").ok().and_then(|name| reader.text(name)));
        }
        reader.charge(path_bytes(&path));
        if let Some(number) = number(reader, folder) {
            folders.insert(number, path.clone());
        }
        if let Ok(next) = folder.get(b"Next") {
            pending.push((next, parent));
        }
        if let Ok(child) = folder.get(b"Child")
            && path.len() < MAX_FOLDER_DEPTH
        {
            pending.push((child, path));
        }
    }
    folders
}

/// Quanto custa uma cópia do caminho de uma pasta.
pub fn path_bytes(path: &[String]) -> usize {
    path.iter().map(String::len).sum()
}

fn number(reader: &Reader<'_>, folder: &Dictionary) -> Option<u32> {
    u32::try_from(reader.value(folder, b"ID")?.as_i64().ok()?).ok()
}

fn is_name(reader: &Reader<'_>, dict: &Dictionary, key: &[u8], expected: &[u8]) -> bool {
    reader
        .value(dict, key)
        .is_some_and(|value| value.as_name().is_ok_and(|name| name == expected))
}
