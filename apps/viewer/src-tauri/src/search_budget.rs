//! Quanto uma busca nos anexos pode extrair, somados todos eles.
//!
//! O teto de cada anexo não basta: a busca abre todos de uma vez, sem que a pessoa os tenha
//! escolhido, e um PDF pequeno consegue trazer milhares que rendem o teto cada um.

use std::sync::Mutex;

/// O máximo de uma busca. Um processo com centenas de peças de texto cabe com folga, e só uma
/// parte disto fica na memória ao mesmo tempo: os anexos são lidos um a um.
pub const MAX_SEARCH_BYTES: u64 = 512 * 1024 * 1024;

/// A conta da busca que está em curso num documento.
#[derive(Debug, Default)]
pub struct SearchBudget {
    current: Mutex<Spending>,
}

#[derive(Debug, Default)]
struct Spending {
    /// O número que o webview deu à busca.
    search: u32,
    bytes: u64,
}

impl SearchBudget {
    /// Reserva até `wanted` bytes para a busca `search` e devolve quanto sobrou para ela. A de
    /// número diferente é outra busca, que começa do zero.
    ///
    /// Reservar antes de extrair, e devolver o que sobrar, impede dois pedidos simultâneos de
    /// contarem com o mesmo resto.
    pub fn reserve(&self, search: u32, wanted: u64) -> u64 {
        let Ok(mut current) = self.current.lock() else {
            return 0;
        };
        if current.search != search {
            *current = Spending { search, bytes: 0 };
        }
        let granted = wanted.min(MAX_SEARCH_BYTES.saturating_sub(current.bytes));
        current.bytes = current.bytes.saturating_add(granted);
        granted
    }

    /// Devolve o que a busca `search` reservou e não gastou.
    pub fn give_back(&self, search: u32, unused: u64) {
        if let Ok(mut current) = self.current.lock()
            && current.search == search
        {
            current.bytes = current.bytes.saturating_sub(unused);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{MAX_SEARCH_BYTES, SearchBudget};

    #[test]
    fn a_search_never_gets_more_than_the_total() {
        let budget = SearchBudget::default();
        let half = MAX_SEARCH_BYTES / 2;
        assert_eq!(budget.reserve(1, half + 10), half + 10);
        assert_eq!(budget.reserve(1, half + 10), half - 10, "só o que resta");
        assert_eq!(budget.reserve(1, 1), 0);
        budget.give_back(1, 5);
        assert_eq!(budget.reserve(1, 100), 5, "o que não se gastou volta");
    }

    #[test]
    fn another_search_starts_from_zero() {
        let budget = SearchBudget::default();
        budget.reserve(1, MAX_SEARCH_BYTES);
        assert_eq!(budget.reserve(2, 100), 100);
        budget.give_back(1, MAX_SEARCH_BYTES);
        assert_eq!(
            budget.reserve(2, MAX_SEARCH_BYTES),
            MAX_SEARCH_BYTES - 100,
            "a busca que acabou não mexe na conta da que está em curso"
        );
    }
}
