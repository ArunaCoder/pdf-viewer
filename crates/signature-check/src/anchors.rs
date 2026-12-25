//! As raízes brasileiras que o app traz, para a assinatura cujo emissor o Windows não conhece.
//!
//! A Microsoft distribui parte das raízes da ICP-Brasil, e a do gov.br não. Sem estas, a
//! assinatura mais comum do país sairia como a de um desconhecido.
//!
//! Uma raiz aqui confirma o nome de quem assinou, e por isso só entra a que o ITI publica como
//! vigente, serve para assinar documento, usa um método que o app confere e tem a impressão
//! digital confirmada. O teste deste módulo trava cada uma, com a fonte; a lista se atualiza por
//! `docs/raizes.md`.

/// A cadeia brasileira de que um certificado faz parte.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Authority {
    /// A Infraestrutura de Chaves Públicas Brasileira.
    IcpBrasil,
    /// A da assinatura eletrônica do gov.br.
    GovBr,
}

const ICP_BRASIL_V5: &[u8] = include_bytes!("../roots/icp-brasil-v5.cer");
const ICP_BRASIL_V12: &[u8] = include_bytes!("../roots/icp-brasil-v12.cer");
const GOV_BR_V1: &[u8] = include_bytes!("../roots/gov-br-v1.cer");

/// As raízes em que uma cadeia pode terminar, além das do Windows.
#[derive(Debug, Clone, Copy)]
pub struct Anchors<'a> {
    /// Cada raiz, e a cadeia que começa nela.
    pub roots: &'a [(&'a [u8], Authority)],
    /// O que ajuda a chegar a elas, e não vale por si: nenhuma cadeia pode terminar neles.
    pub helpers: &'a [&'a [u8]],
}

impl Anchors<'_> {
    /// De que cadeia é a raiz `certificate`, se é uma das daqui, byte a byte.
    pub fn authority_of(&self, certificate: &[u8]) -> Option<Authority> {
        let (_, authority) = self.roots.iter().find(|&&(root, _)| root == certificate)?;
        Some(*authority)
    }
}

/// As que o app traz.
pub const BRAZILIAN: Anchors<'static> = Anchors {
    roots: &ROOTS,
    helpers: &HELPERS,
};

/// As raízes.
pub const ROOTS: [(&[u8], Authority); 3] = [
    (ICP_BRASIL_V5, Authority::IcpBrasil),
    (ICP_BRASIL_V12, Authority::IcpBrasil),
    (GOV_BR_V1, Authority::GovBr),
];

/// Os emissores do gov.br entre a raiz e a pessoa: a assinatura dele só traz o certificado dela.
pub const HELPERS: [&[u8]; 2] = [
    include_bytes!("../roots/gov-br-v1-intermediate.cer"),
    include_bytes!("../roots/gov-br-v1-final.cer"),
];
