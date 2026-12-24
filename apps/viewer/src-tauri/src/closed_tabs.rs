//! As abas fechadas nesta sessão do app, para reabrir a última, uma de cada vez.
//!
//! Ficam só na memória, e o app fechado as esquece. Quem decide o que pode entrar aqui e
//! quando tudo sai é a régua de privacidade, em [`crate::memory`].

use std::collections::HashSet;
use std::path::Path;

use serde::Deserialize;

use crate::documents::{DocumentId, Source};
use crate::file_version::same_path;
use crate::reading::ReadingView;

/// Quantas abas fechadas se pode reabrir.
const MAX_TABS: usize = 25;

/// O que a página diz da aba que está fechando.
#[derive(Debug, Clone, Deserialize)]
pub struct LeftTab {
    /// O lugar dela na faixa, a partir de zero.
    pub place: usize,
    /// Como o documento estava; `None` se ele não chegou a aparecer.
    pub view: Option<ReadingView>,
}

/// Uma aba fechada.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClosedTab {
    /// O documento que ela mostrava.
    pub id: DocumentId,
    pub name: String,
    pub source: Source,
    pub place: usize,
    pub view: Option<ReadingView>,
}

/// As abas fechadas, da mais antiga para a mais nova.
#[derive(Debug, Default)]
pub struct ClosedTabs(Vec<ClosedTab>);

impl ClosedTabs {
    pub fn push(&mut self, tab: ClosedTab) {
        self.0.push(tab);
        let excess = self.0.len().saturating_sub(MAX_TABS);
        self.0.drain(..excess);
    }

    /// Tira daqui a aba a reabrir: a última fechada. Do anexo cujo documento também foi fechado
    /// volta primeiro o documento, que é de onde ele sai; sem o documento, o anexo não volta.
    pub fn take_last(&mut self, open: &HashSet<DocumentId>) -> Option<ClosedTab> {
        while let Some(last) = self.0.last() {
            let mut found = Some(last);
            while let Some(ClosedTab {
                source: Source::Attachment { parent, .. },
                ..
            }) = found
                && !open.contains(parent)
            {
                found = self.0.iter().find(|tab| tab.id == *parent);
            }
            match found.map(|tab| tab.id) {
                Some(id) => return self.remove(id),
                None => self.0.pop(),
            };
        }
        None
    }

    fn remove(&mut self, id: DocumentId) -> Option<ClosedTab> {
        let position = self.0.iter().position(|tab| tab.id == id)?;
        Some(self.0.remove(position))
    }

    /// O documento que era `old` voltou como `new`, e os anexos dele se abrem deste.
    pub fn reopened(&mut self, old: DocumentId, new: DocumentId) {
        for tab in &mut self.0 {
            if let Source::Attachment { parent, .. } = &mut tab.source
                && *parent == old
            {
                *parent = new;
            }
        }
    }

    /// O arquivo `path` abriu por outro caminho, como o documento `id`: já não há o que reabrir.
    pub fn opened(&mut self, id: DocumentId, path: &Path) {
        while let Some(closed) = self.find_file(path) {
            self.remove(closed);
            self.reopened(closed, id);
        }
    }

    /// Esquece o arquivo `path`.
    pub fn forget_file(&mut self, path: &Path) {
        while let Some(closed) = self.find_file(path) {
            self.remove(closed);
        }
    }

    /// Esquece como os documentos estavam, e mantém as abas.
    pub fn clear_views(&mut self) {
        for tab in &mut self.0 {
            tab.view = None;
        }
    }

    pub fn clear(&mut self) {
        self.0.clear();
    }

    fn find_file(&self, path: &Path) -> Option<DocumentId> {
        let is_it = |tab: &&ClosedTab| matches!(&tab.source, Source::File(file) if same_path(file, path));
        self.0.iter().find(is_it).map(|tab| tab.id)
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;
    use std::path::{Path, PathBuf};

    use pdf_attachments::AttachmentId;

    use super::{ClosedTab, ClosedTabs, MAX_TABS};
    use crate::documents::{DocumentId, Source};

    fn tab(id: DocumentId, source: Source) -> ClosedTab {
        ClosedTab {
            id,
            name: format!("{id}.pdf"),
            source,
            place: 0,
            view: None,
        }
    }

    fn file(id: DocumentId) -> ClosedTab {
        tab(id, Source::File(PathBuf::from(format!("{id}.pdf"))))
    }

    fn attachment(id: DocumentId, parent: DocumentId) -> ClosedTab {
        tab(
            id,
            Source::Attachment {
                parent,
                attachment: AttachmentId::new(0),
            },
        )
    }

    fn closed(tabs: impl IntoIterator<Item = ClosedTab>) -> ClosedTabs {
        let mut closed = ClosedTabs::default();
        for tab in tabs {
            closed.push(tab);
        }
        closed
    }

    /// As que voltam, na ordem, com `open` abertos o tempo todo e cada uma aberta ao voltar.
    fn returning(mut closed: ClosedTabs, open: &[DocumentId]) -> Vec<DocumentId> {
        let mut open: HashSet<DocumentId> = open.iter().copied().collect();
        let mut order = Vec::new();
        while let Some(tab) = closed.take_last(&open) {
            open.insert(tab.id);
            order.push(tab.id);
        }
        order
    }

    #[test]
    fn the_last_one_closed_comes_back_first_and_the_oldest_are_forgotten() {
        assert_eq!(returning(closed([file(1), file(2), file(3)]), &[]), [3, 2, 1]);
        let many = closed((1..=30).map(file));
        assert_eq!(returning(many, &[]).len(), MAX_TABS);
    }

    #[test]
    fn an_attachment_waits_for_the_document_it_comes_from() {
        assert_eq!(returning(closed([attachment(5, 1)]), &[1]), [5]);
        // O documento fechado antes do anexo dele volta antes, mesmo de dentro de outro anexo.
        assert_eq!(
            returning(closed([file(1), attachment(4, 1), attachment(5, 4)]), &[]),
            [1, 4, 5]
        );
        assert_eq!(
            returning(closed([file(2), attachment(5, 1)]), &[]),
            [2],
            "sem o documento, o anexo não tem de onde voltar"
        );
    }

    #[test]
    fn the_attachments_follow_the_document_that_came_back_with_another_id() {
        let mut tabs = closed([attachment(5, 1), file(1)]);
        tabs.opened(9, Path::new("1.PDF"));
        assert_eq!(tabs.take_last(&HashSet::from([9])).map(|tab| tab.id), Some(5));
        assert_eq!(tabs.take_last(&HashSet::from([9])), None, "o que já abriu não reabre");
    }

    #[test]
    fn a_forgotten_file_does_not_come_back() {
        let mut tabs = closed([file(1), file(2)]);
        tabs.forget_file(Path::new("2.pdf"));
        assert_eq!(returning(tabs, &[]), [1]);
    }
}
