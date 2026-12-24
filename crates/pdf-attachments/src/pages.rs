//! A árvore de páginas (PDF 32000-1 §7.7.3), na ordem do documento.

use std::collections::HashSet;

use lopdf::{Dictionary, Document, Object};

use crate::collect::{resolve_array, resolve_dict};

/// As páginas de um documento.
#[derive(Default)]
pub struct Pages<'a> {
    /// Cada página que se lê, uma vez, com o número dela. A que a árvore cita de novo só conta:
    /// percorrê-la a cada citação multiplicaria o trabalho de quem lê as anotações.
    pub found: Vec<(u32, &'a Dictionary)>,
    /// Se parte da árvore não se lê.
    pub has_gap: bool,
    /// Se a árvore conta mais páginas do que se acharam.
    pub is_short: bool,
}

/// Percorre a árvore de páginas do documento.
///
/// É página o que se diz uma ou não tem filhos, como nos outros leitores: há produtor que não
/// escreve o tipo. A que não se lê ocupa o número dela.
pub fn pages(document: &Document) -> Pages<'_> {
    let root = document.catalog().and_then(|catalog| catalog.get(b"Pages")).ok();
    let mut pages = Pages::default();
    let mut visited = HashSet::new();
    let mut pending: Vec<&Object> = root.into_iter().collect();
    let mut count = 0_u32;
    while let Some(node) = pending.pop() {
        let (id, node) = match document.dereference(node) {
            Ok((id, Object::Dictionary(node))) => (id, node),
            other => {
                count = count.saturating_add(1);
                pages.has_gap |= !matches!(other, Ok((_, Object::Null)));
                continue;
            }
        };
        let is_page = node.has_type(b"Page") || !(node.has(b"Kids") || node.has_type(b"Pages"));
        if is_page {
            count = count.saturating_add(1);
        }
        if id.is_some_and(|id| !visited.insert(id)) {
            continue;
        }
        if is_page {
            pages.found.push((count, node));
        } else if let Some(kids) = resolve_array(document, node.get(b"Kids").ok()) {
            pending.extend(kids.iter().rev());
        } else {
            pages.has_gap = true;
        }
    }
    // Documento sem página nenhuma não existe.
    pages.has_gap |= count == 0;
    pages.is_short = count < declared_count(document);
    pages
}

/// Quantas páginas a raiz da árvore diz ter; ao menos uma.
fn declared_count(document: &Document) -> u32 {
    document
        .catalog()
        .ok()
        .and_then(|catalog| resolve_dict(document, catalog.get(b"Pages").ok()))
        .and_then(|pages| document.dereference(pages.get(b"Count").ok()?).ok()?.1.as_i64().ok())
        .and_then(|count| u32::try_from(count).ok())
        .map_or(1, |count| count.max(1))
}
