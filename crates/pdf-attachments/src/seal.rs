//! O que é preciso para conferir uma assinatura: os trechos do arquivo que ela diz abranger e o
//! valor dela, tirados do próprio arquivo.
//!
//! Uma assinatura só se confere se não houver dúvida sobre **o que** ela assina. A régua é mais
//! estrita que a da cobertura ([`super::signatures::Coverage`]), que só descreve:
//!
//! - o trecho de fora é, com os sinais `<` e `>`, o valor de `/Contents` do dicionário da
//!   assinatura, e nada mais;
//! - o dicionário que o documento usa é o que está nesse lugar, dentro do que foi assinado. Um
//!   que tenha sido regravado depois poderia dizer outro motivo e outra data com o valor de uma
//!   assinatura boa.
//!
//! O que não passa por ela é [`Seal::Unsound`], e o veredito é que não se sabe.

use std::collections::HashMap;
use std::ops::Range;

use lopdf::{Dictionary, Document, Object, ObjectId};
use memchr::memmem;

use crate::syntax::is_whitespace;

/// O maior valor de assinatura (`/Contents`) que se lê, em hexadecimal. Um com a cadeia de
/// certificados e as listas de revogação embutidas tem dezenas de KB.
pub const MAX_CONTENTS_BYTES: usize = 8 * 1024 * 1024;

/// O quanto o dicionário pode ocupar antes do valor. O resto dele são uns poucos textos.
const MAX_ENTRIES_BYTES: usize = 1024 * 1024;

/// Se há como conferir a assinatura, e com quê.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Seal {
    /// Uma assinatura CMS separada do conteúdo, com os trechos bem definidos.
    Detached(Detached),
    /// Uma assinatura de outro formato, ou um carimbo de tempo.
    OtherFormat,
    /// Os intervalos ou o lugar do valor não deixam certeza do que foi assinado.
    Unsound,
}

/// Uma assinatura separada do conteúdo: o arquivo do começo até um ponto, menos o valor dela.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Detached {
    /// As regras que a assinatura diz seguir.
    pub profile: Profile,
    /// O lugar do valor, com os sinais `<` e `>`.
    hole: Range<usize>,
    end: usize,
}

/// As regras de uma assinatura CMS separada.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Profile {
    /// `adbe.pkcs7.detached` (ISO 32000-1 §12.8.3.3).
    Pkcs7,
    /// `ETSI.CAdES.detached`, o formato das assinaturas avançadas europeias (ETSI EN 319 142-1).
    Cades,
}

impl Detached {
    /// Os dois trechos assinados de `bytes`, o arquivo de onde a assinatura foi lida.
    #[must_use]
    pub fn signed<'a>(&self, bytes: &'a [u8]) -> [&'a [u8]; 2] {
        [
            bytes.get(..self.hole.start).unwrap_or_default(),
            bytes.get(self.hole.end..self.end).unwrap_or_default(),
        ]
    }

    /// O valor da assinatura, com os zeros que sobram no lugar reservado a ele; `None` se
    /// `bytes` não for o arquivo de onde ela foi lida.
    #[must_use]
    pub fn value(&self, bytes: &[u8]) -> Option<Vec<u8>> {
        let digits = bytes.get(self.hole.clone())?.strip_prefix(b"<")?.strip_suffix(b">")?;
        let mut value = Vec::with_capacity(digits.len() / 2);
        let mut high = None;
        for &byte in digits.iter().filter(|&&byte| !is_whitespace(byte)) {
            let digit = u8::try_from(char::from(byte).to_digit(16)?).ok()?;
            if let Some(high) = high.take() {
                value.push(high << 4 | digit);
            } else {
                high = Some(digit);
            }
        }
        // Um dígito sem par é um valor cortado.
        high.is_none().then_some(value)
    }
}

/// O que uma assinatura abrange: de zero a `end`, menos `hole`.
pub struct Covered {
    pub hole: Range<usize>,
    pub end: usize,
}

/// Lê de `dict` o que é preciso para conferir a assinatura. `places` diz de que posição do
/// arquivo saiu cada dicionário com `/ByteRange`.
pub fn seal(
    document: &Document,
    dict: &Dictionary,
    covered: Option<&Covered>,
    places: &HashMap<ObjectId, usize>,
    bytes: &[u8],
) -> Seal {
    let profile = match dict.get(b"SubFilter").and_then(Object::as_name) {
        // O carimbo de tempo atesta uma data, e não quem assinou, seja qual for o formato dele.
        _ if is_timestamp(dict) => return Seal::OtherFormat,
        Ok(b"adbe.pkcs7.detached") => Profile::Pkcs7,
        Ok(b"ETSI.CAdES.detached") => Profile::Cades,
        _ => return Seal::OtherFormat,
    };
    match covered {
        Some(Covered { hole, end }) if is_own_value(document, dict, hole, places, bytes) => Seal::Detached(Detached {
            profile,
            hole: hole.clone(),
            end: *end,
        }),
        _ => Seal::Unsound,
    }
}

/// Se `hole` é o valor de `/Contents` de `dict`, no lugar do arquivo de onde `dict` saiu.
fn is_own_value(
    document: &Document,
    dict: &Dictionary,
    hole: &Range<usize>,
    places: &HashMap<ObjectId, usize>,
    bytes: &[u8],
) -> bool {
    let owner = places
        .iter()
        .filter(|&(_, &at)| at < hole.start)
        .max_by_key(|&(_, &at)| at);
    let Some((&id, &at)) = owner else { return false };
    let is_the_same = document
        .get_object(id)
        .and_then(Object::as_dict)
        .is_ok_and(|found| std::ptr::eq(found, dict));
    let before = bytes.get(at..hole.start).unwrap_or_default();
    is_the_same
        && before.len() <= MAX_ENTRIES_BYTES
        && memmem::find(before, b"endobj").is_none()
        && before.trim_ascii_end().ends_with(b"/Contents")
        && bytes
            .get(hole.clone())
            .is_some_and(|value| value.starts_with(b"<") && value.ends_with(b">"))
}

pub fn is_timestamp(dict: &Dictionary) -> bool {
    let names = |key: &[u8], expected: &[u8]| {
        dict.get(key)
            .and_then(Object::as_name)
            .is_ok_and(|name| name == expected)
    };
    names(b"Type", b"DocTimeStamp") || names(b"SubFilter", b"ETSI.RFC3161")
}
