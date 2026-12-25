//! O que só o sistema sabe responder: se uma assinatura bate com uma chave, e se um certificado
//! chega a um emissor em que ele confia.

use std::time::Instant;

use crate::algorithm::Scheme;
use crate::certificate::Usage;
use crate::moment::Moment;

/// Quem faz a conta da assinatura e monta a cadeia de certificados.
///
/// Nenhuma das duas pode usar a rede: o app não a acessa por conta própria.
pub trait Platform: Sync {
    /// Se `signature` é a assinatura de `message` com a chave pública `key`
    /// (`SubjectPublicKeyInfo`). O resumo é o de `scheme`.
    ///
    /// # Errors
    ///
    /// [`Unavailable`] quando a conta não foi feita, o que não é o mesmo que "não bate".
    fn verifies(&self, scheme: Scheme, key: &[u8], message: Message<'_>, signature: &[u8])
    -> Result<bool, Unavailable>;

    /// A cadeia do certificado de `request` até uma das raízes do sistema.
    ///
    /// # Errors
    ///
    /// [`Unavailable`] quando ela não foi montada, ou não no prazo.
    fn chain(&self, request: ChainRequest<'_>) -> Result<Chain, Unavailable>;

    /// Se algum de `certificates` está entre os que a pessoa, ou a empresa dela, mandou o sistema
    /// recusar.
    ///
    /// # Errors
    ///
    /// [`Unavailable`] quando a lista não foi lida, ou não até `deadline`.
    fn refuses(&self, certificates: &[Vec<u8>], deadline: Instant) -> Result<bool, Unavailable>;
}

/// O que uma assinatura assina, na forma em que se tem à mão.
#[derive(Debug, Clone, Copy)]
pub enum Message<'a> {
    /// Os bytes.
    Whole(&'a [u8]),
    /// O resumo deles: um documento inteiro não se copia para isto.
    Digest(&'a [u8]),
}

/// O pedido de uma cadeia de certificados.
#[derive(Debug, Clone, Copy)]
pub struct ChainRequest<'a> {
    /// O certificado de quem assinou.
    pub certificate: &'a [u8],
    /// Os que vieram junto na assinatura.
    pub others: &'a [&'a [u8]],
    /// O dia em que a cadeia tem de estar no prazo.
    pub at: Moment,
    /// O uso que ela tem de permitir.
    pub usage: Usage,
    /// Até quando esperar a resposta.
    pub deadline: Instant,
}

/// A cadeia que se montou.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Chain {
    /// O que se conclui dela.
    pub status: ChainStatus,
    /// Os certificados, a raiz inclusive.
    pub certificates: Vec<Vec<u8>>,
}

/// O veredito sobre uma cadeia de certificados.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChainStatus {
    /// Chega a uma das raízes aceitas, sem defeito.
    Trusted,
    /// Não chega: a raiz é outra, ou falta um certificado no caminho.
    Unknown,
    /// Um certificado foi revogado ou está na lista dos que ele recusa.
    Blocked,
    /// A cadeia não permite o uso pedido.
    WrongUsage,
    /// Um emissor estava fora do prazo.
    Expired,
    /// Outro defeito: assinatura que não bate, emissor que não pode emitir.
    Broken,
}

/// O sistema não respondeu.
#[derive(Debug, thiserror::Error)]
pub enum Unavailable {
    /// A resposta não veio no prazo.
    #[error("the system did not answer in time")]
    TimedOut,
    /// Outra falha, ou um sistema que não é o Windows.
    #[error("the system could not check: {0}")]
    Failed(String),
}
