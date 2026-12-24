//! A leitura do documento com a conta do que ela já custou.
//!
//! No PDF, mil especificações podem citar por referência o mesmo texto ou a mesma lista. No
//! arquivo ele existe uma vez; na lista de anexos, cada um tem a sua cópia, e o índice
//! cresceria com o produto dos dois. O [`Reader`] corta cada texto e desconta tudo o que se
//! copia do documento de um orçamento só, e quem monta a lista para quando ele acaba.

use std::cell::Cell;

use lopdf::{Dictionary, Document, Object};

use crate::text;

/// O documento e o que ainda se pode copiar dele.
pub struct Reader<'a> {
    pub document: &'a Document,
    bytes_left: Cell<usize>,
}

impl<'a> Reader<'a> {
    pub const fn new(document: &'a Document, budget: usize) -> Self {
        Self {
            document,
            bytes_left: Cell::new(budget),
        }
    }

    /// Desconta `bytes` do orçamento. Quem lê termina o anexo em que está: o que passa do
    /// orçamento é no máximo um deles.
    pub fn charge(&self, bytes: usize) {
        self.bytes_left.set(self.bytes_left.get().saturating_sub(bytes));
    }

    pub const fn is_exhausted(&self) -> bool {
        self.bytes_left.get() == 0
    }

    /// O texto de `object`, direto ou pela referência, como se exibe.
    pub fn text(&self, object: &Object) -> Option<String> {
        let bytes = self.resolve(object)?.as_str().ok()?;
        self.charged(bytes, text::display(bytes))
    }

    /// O nome PDF de `key` em `dict`, como texto. O parser já desfez os escapes `#2F`.
    pub fn name(&self, dict: &Dictionary, key: &[u8]) -> Option<String> {
        let bytes = self.value(dict, key)?.as_name().ok()?;
        let name = String::from_utf8_lossy(text::cut(bytes));
        let name = name.trim();
        self.charged(bytes, (!name.is_empty()).then(|| name.to_owned()))
    }

    /// O valor de `key` em `dict`, direto ou pela referência.
    pub fn value<'d>(&self, dict: &'d Dictionary, key: &[u8]) -> Option<&'d Object>
    where
        'a: 'd,
    {
        self.resolve(dict.get(key).ok()?)
    }

    /// O objeto que `object` é, ou para o qual aponta.
    pub fn resolve<'d>(&self, object: &'d Object) -> Option<&'d Object>
    where
        'a: 'd,
    {
        Some(self.document.dereference(object).ok()?.1)
    }

    /// `text`, descontado: o que se leu de `bytes` é o trabalho, e o que saiu é a memória.
    fn charged(&self, bytes: &[u8], text: Option<String>) -> Option<String> {
        self.charge(text::cut(bytes).len().max(text.as_ref().map_or(0, String::len)));
        text
    }
}
