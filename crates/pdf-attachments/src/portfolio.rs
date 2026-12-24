//! O portfólio: o PDF que é uma pasta de arquivos com uma capa (`/Collection`, ISO 32000-2
//! §12.3.5), e a forma como o documento pede para os anexos serem mostrados.

use std::collections::{HashMap, HashSet};

use lopdf::{Dictionary, Document, Object, ObjectId};

use crate::collect::resolve_dict;
use crate::text::display_text;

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
    pub fn read(document: &Document) -> Self {
        let Ok(catalog) = document.catalog() else {
            return Self::default();
        };
        let asks_for_panel = is_name(document, catalog, b"PageMode", b"UseAttachments");
        let Some(collection) = resolve_dict(document, catalog.get(b"Collection").ok()) else {
            return Self {
                opens_panel: asks_for_panel,
                ..Self::default()
            };
        };
        Self {
            is_declared: true,
            opens_panel: asks_for_panel || !is_name(document, collection, b"View", b"H"),
            initial_key: collection.get(b"D").ok().and_then(|key| display_text(document, key)),
            folders: read_folders(document, collection),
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
fn read_folders(document: &Document, collection: &Dictionary) -> HashMap<u32, Vec<String>> {
    let mut folders = HashMap::new();
    let mut visited: HashSet<ObjectId> = HashSet::new();
    let mut pending: Vec<(&Object, Vec<String>)> = collection
        .get(b"Folders")
        .ok()
        .map(|root| (root, Vec::new()))
        .into_iter()
        .collect();
    while let Some((folder, parent)) = pending.pop() {
        let Some((Some(id), Object::Dictionary(folder))) = document.dereference(folder).ok() else {
            continue;
        };
        if visited.len() >= MAX_FOLDERS || !visited.insert(id) {
            continue;
        }
        let is_root = visited.len() == 1;
        let mut path = parent.clone();
        if !is_root {
            path.extend(folder.get(b"Name").ok().and_then(|name| display_text(document, name)));
        }
        if let Some(number) = number(document, folder) {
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

fn number(document: &Document, folder: &Dictionary) -> Option<u32> {
    let id = document.dereference(folder.get(b"ID").ok()?).ok()?.1.as_i64().ok()?;
    u32::try_from(id).ok()
}

fn is_name(document: &Document, dict: &Dictionary, key: &[u8], expected: &[u8]) -> bool {
    dict.get(key)
        .and_then(|value| document.dereference(value))
        .is_ok_and(|(_, value)| value.as_name().is_ok_and(|name| name == expected))
}
