//! As abas da última vez, em `session.json` no diretório de configuração.
//!
//! O arquivo diz também se o app fechou por bem. O que não fechou pode ter caído por causa de
//! um dos documentos que estavam abertos, e reabri-los sozinho o derrubaria outra vez, sem
//! saída: nesse caso as abas são oferecidas, e quem decide é a pessoa. Conta como queda também
//! a janela fechada com um documento que nunca apareceu — é o que resta a fazer a quem tem o
//! app travado na frente.

use std::collections::HashSet;
use std::io;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::documents::DocumentId;
use crate::stored_json;

/// As abas da página: na ordem da tela, e a que está à frente.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Tabs {
    pub order: Vec<DocumentId>,
    pub active: Option<DocumentId>,
}

/// As abas em disco.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct StoredTabs {
    /// Os arquivos, na ordem da tela.
    #[serde(rename = "tabs")]
    pub paths: Vec<PathBuf>,
    /// A posição da que estava à frente.
    pub active: Option<usize>,
    /// Se o app fechou por bem.
    #[serde(default)]
    finished: bool,
}

impl StoredTabs {
    /// As abas de uma sessão em curso.
    pub const fn new(paths: Vec<PathBuf>, active: Option<usize>) -> Self {
        Self {
            paths,
            active,
            finished: false,
        }
    }
}

/// As abas desta sessão, e as da anterior enquanto houver o que fazer com elas.
pub struct SessionTabs {
    file: PathBuf,
    /// As abas da página, que as recebe de volta se recarregar.
    current: Tabs,
    stored: StoredTabs,
    /// As abas de uma sessão que não terminou bem.
    offered: Option<StoredTabs>,
    /// Os documentos entregues à página que ainda não apareceram.
    loading: HashSet<DocumentId>,
}

impl SessionTabs {
    /// As abas guardadas em `file`. Não toca no disco.
    pub fn new(file: PathBuf) -> Self {
        Self {
            file,
            current: Tabs::default(),
            stored: StoredTabs::default(),
            offered: None,
            loading: HashSet::new(),
        }
    }

    /// Começa a sessão: devolve as abas a reabrir, se a anterior terminou bem. As de uma que
    /// não terminou ficam para [`Self::take_offered`].
    pub fn begin(&mut self) -> Option<StoredTabs> {
        let last = stored_json::read(&self.file, |bytes| {
            serde_json::from_slice::<StoredTabs>(bytes).map_err(|error| error.to_string())
        })?;
        if last.paths.is_empty() {
            return None;
        }
        if !last.finished {
            self.offered = Some(last);
            return None;
        }
        // Daqui até a página dizer as abas dela, uma queda ainda é desta sessão.
        self.stored = StoredTabs {
            finished: false,
            ..last.clone()
        };
        if let Err(error) = stored_json::write(&self.file, &self.stored) {
            log::warn!("could not mark the session as started: {error}");
        }
        Some(last)
    }

    /// Quantas abas há para oferecer.
    pub fn offered(&self) -> usize {
        self.offered.as_ref().map_or(0, |tabs| tabs.paths.len())
    }

    /// As abas oferecidas, que a pessoa aceitou.
    pub const fn take_offered(&mut self) -> Option<StoredTabs> {
        self.offered.take()
    }

    /// A pessoa não quer as abas oferecidas.
    ///
    /// # Errors
    ///
    /// A falha de apagar o arquivo.
    pub fn refuse(&mut self) -> io::Result<()> {
        // Com abas novas, o arquivo já é o delas.
        if self.offered.take().is_some() && self.stored.paths.is_empty() {
            stored_json::erase(&self.file)
        } else {
            Ok(())
        }
    }

    /// As abas da página.
    pub const fn current(&self) -> &Tabs {
        &self.current
    }

    /// A página arrumou as abas de outro jeito.
    pub fn set_current(&mut self, tabs: Tabs) {
        self.current = tabs;
    }

    /// O documento que a próxima página põe à frente.
    pub const fn activate(&mut self, id: DocumentId) {
        self.current.active = Some(id);
    }

    /// Guarda as abas para a próxima vez.
    ///
    /// # Errors
    ///
    /// A falha de gravar.
    pub fn store(&mut self, paths: Vec<PathBuf>, active: Option<usize>) -> io::Result<()> {
        // Sem aba nenhuma, as que foram oferecidas continuam sendo a melhor memória.
        if paths.is_empty() && self.offered.is_some() {
            return Ok(());
        }
        let tabs = StoredTabs::new(paths, active);
        if tabs == self.stored {
            return Ok(());
        }
        self.stored = tabs;
        if self.stored.paths.is_empty() {
            stored_json::erase(&self.file)
        } else {
            stored_json::write(&self.file, &self.stored)
        }
    }

    /// Esquece as abas guardadas e as oferecidas.
    ///
    /// # Errors
    ///
    /// A falha de apagar o arquivo.
    pub fn erase(&mut self) -> io::Result<()> {
        self.stored = StoredTabs::default();
        self.offered = None;
        stored_json::erase(&self.file)
    }

    /// A página recebeu os bytes do documento `id`.
    pub fn loading(&mut self, id: DocumentId) {
        self.loading.insert(id);
    }

    /// O documento `id` apareceu, ou a página disse por que não.
    pub fn loaded(&mut self, id: DocumentId) {
        self.loading.remove(&id);
    }

    /// Uma página acabou de subir: o que a anterior carregava foi com ela.
    pub fn page_arrived(&mut self) {
        self.loading.clear();
    }

    /// O app está fechando.
    ///
    /// # Errors
    ///
    /// A falha de gravar.
    pub fn finish(&mut self) -> io::Result<()> {
        if self.stored.paths.is_empty() || !self.loading.is_empty() {
            return Ok(());
        }
        self.stored.finished = true;
        stored_json::write(&self.file, &self.stored)
    }
}

#[cfg(test)]
mod tests {
    use std::error::Error;
    use std::fs;
    use std::path::{Path, PathBuf};

    use serde_json::{Value, json};

    use super::SessionTabs;

    type TestResult = Result<(), Box<dyn Error>>;

    fn paths(names: &[&str]) -> Vec<PathBuf> {
        names.iter().map(PathBuf::from).collect()
    }

    fn stored(file: &Path) -> Result<Value, Box<dyn Error>> {
        Ok(serde_json::from_slice(&fs::read(file)?)?)
    }

    #[test]
    fn the_tabs_of_a_session_that_ended_well_come_back() -> TestResult {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("session.json");
        let mut session = SessionTabs::new(file.clone());
        assert_eq!(session.begin(), None, "a primeira vez não tem o que reabrir");
        session.store(paths(&["a.pdf", "b.pdf"]), Some(1))?;
        session.finish()?;
        assert_eq!(
            stored(&file)?,
            json!({ "tabs": ["a.pdf", "b.pdf"], "active": 1, "finished": true })
        );

        let mut next = SessionTabs::new(file);
        let last = next.begin().ok_or("as abas voltam")?;
        assert_eq!((last.paths, last.active), (paths(&["a.pdf", "b.pdf"]), Some(1)));
        assert_eq!(next.offered(), 0);
        Ok(())
    }

    #[test]
    fn a_session_that_fell_is_offered_and_not_reopened() -> TestResult {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("session.json");
        let mut session = SessionTabs::new(file.clone());
        session.store(paths(&["a.pdf"]), Some(0))?;
        session.finish()?;

        // Esta reabriu as abas e caiu antes de a página sequer as mostrar.
        SessionTabs::new(file.clone()).begin().ok_or("reabre")?;

        let mut after = SessionTabs::new(file.clone());
        assert_eq!(after.begin(), None);
        assert_eq!(after.offered(), 1);
        after.store(Vec::new(), None)?;
        after.finish()?;

        let mut later = SessionTabs::new(file.clone());
        assert_eq!(later.begin(), None);
        assert_eq!(later.offered(), 1, "sem resposta e sem outra aba, a oferta continua");
        assert!(later.take_offered().is_some());
        assert_eq!(later.offered(), 0);

        let mut refused = SessionTabs::new(file.clone());
        assert_eq!(refused.begin(), None);
        refused.refuse()?;
        assert!(!file.exists(), "recusadas, não voltam a ser oferecidas");
        Ok(())
    }

    #[test]
    fn closing_the_window_on_a_document_that_never_appeared_counts_as_a_fall() -> TestResult {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("session.json");
        for (appears, offered) in [(true, 0), (false, 1)] {
            let mut session = SessionTabs::new(file.clone());
            session.loading(1);
            session.store(paths(&["a.pdf"]), Some(0))?;
            if appears {
                session.loaded(1);
            }
            session.finish()?;
            let mut next = SessionTabs::new(file.clone());
            assert_eq!(next.begin().is_some(), appears);
            assert_eq!(next.offered(), offered);
        }
        Ok(())
    }

    #[test]
    fn without_tabs_nothing_stays_on_the_disk() -> TestResult {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("session.json");
        let mut session = SessionTabs::new(file.clone());
        session.store(paths(&["a.pdf"]), Some(0))?;
        session.store(Vec::new(), None)?;
        session.finish()?;
        assert_eq!(fs::read_dir(dir.path())?.count(), 0);

        fs::write(&file, "{")?;
        let mut session = SessionTabs::new(file);
        assert_eq!(session.begin(), None);
        session.erase()?;
        assert_eq!(fs::read_dir(dir.path())?.count(), 0, "nem o que não se entendeu");
        Ok(())
    }
}
