//! O orçamento de uma leitura: quanto trabalho um PDF pode pedir antes de o leitor desistir.
//!
//! Cada limite deste crate cerca uma estrutura — um stream, um objeto, uma lista. Nenhum
//! deles, sozinho, cerca a combinação: o mesmo trecho do arquivo pode ser citado por milhares
//! de objetos, e o custo é o produto. O orçamento é um só para a leitura inteira e se gasta a
//! cada byte percorrido ou descomprimido, venha ele de onde vier.

use std::cell::Cell;

/// O trabalho que qualquer arquivo pode pedir, por menor que seja.
const BASE: u64 = 256 * 1024 * 1024;

/// O que cada byte do arquivo acrescenta ao [`BASE`].
const PER_BYTE: u64 = 8;

/// O teto, por maior que seja o arquivo.
const CEILING: u64 = 2 * 1024 * 1024 * 1024;

/// A leitura passou do que se dispõe a gastar com o arquivo.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Exhausted;

/// O que resta gastar, em bytes de trabalho. Esgotado, continua esgotado: a leitura para ali.
pub struct Budget {
    left: Cell<u64>,
    has_refused: Cell<bool>,
}

impl Budget {
    /// O orçamento de um arquivo de `file_bytes`.
    pub fn for_file(file_bytes: usize) -> Self {
        let file_bytes = u64::try_from(file_bytes).unwrap_or(u64::MAX);
        let left = file_bytes.saturating_mul(PER_BYTE).saturating_add(BASE).min(CEILING);
        Self {
            left: Cell::new(left),
            has_refused: Cell::new(false),
        }
    }

    /// Gasta `amount`, ou esgota o que resta.
    pub fn spend(&self, amount: usize) -> Result<(), Exhausted> {
        let left = u64::try_from(amount)
            .ok()
            .and_then(|amount| self.left.get().checked_sub(amount))
            .filter(|&left| left > 0);
        self.left.set(left.unwrap_or(0));
        left.map(drop).ok_or(Exhausted)
    }

    pub const fn is_exhausted(&self) -> bool {
        self.left.get() == 0
    }

    /// Anota que uma parte do arquivo foi deixada de lado por passar do limite dela.
    pub fn refuse(&self) {
        self.has_refused.set(true);
    }

    /// Se algo do arquivo ficou sem ler por causa dos limites, e não por estar danificado.
    pub const fn was_exceeded(&self) -> bool {
        self.has_refused.get() || self.is_exhausted()
    }
}

#[cfg(test)]
mod tests {
    use super::{BASE, Budget, CEILING, Exhausted};

    #[test]
    fn it_grows_with_the_file_up_to_a_ceiling() {
        assert_eq!(Budget::for_file(0).left.get(), BASE);
        assert_eq!(Budget::for_file(1000).left.get(), BASE + 8000);
        assert_eq!(Budget::for_file(usize::MAX).left.get(), CEILING);
    }

    #[test]
    fn once_exhausted_it_stays_so() {
        let budget = Budget::for_file(0);
        assert_eq!(budget.spend(1), Ok(()));
        assert!(!budget.is_exhausted());
        assert_eq!(budget.spend(usize::MAX), Err(Exhausted));
        assert!(budget.is_exhausted());
        assert_eq!(budget.spend(1), Err(Exhausted), "o pedido pequeno não cabe mais");
        assert!(budget.was_exceeded());
    }

    #[test]
    fn a_refused_part_does_not_stop_the_reading() {
        let budget = Budget::for_file(0);
        budget.refuse();
        assert!(budget.was_exceeded() && !budget.is_exhausted());
        assert_eq!(budget.spend(1), Ok(()));
    }
}
