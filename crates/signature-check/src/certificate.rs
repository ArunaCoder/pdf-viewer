//! O certificado de quem assinou (X.509, RFC 5280): o nome, o emissor, o prazo e para que serve.
//!
//! O que está aqui é o que o certificado **diz**. Que ele foi mesmo emitido por quem diz, e que
//! o emissor merece confiança, quem responde são o Windows ([`crate::platform`]) e, das raízes que o
//! app traz, o [`crate::chain`].

use pdf_attachments::clean_text;

use crate::Reason;
use crate::algorithm::{Algorithm, Key};
use crate::der::{BIT_STRING, BOOLEAN, Element, INTEGER, Malformed, OCTET_STRING, OID, Reader, SEQUENCE, SET, context};
use crate::moment::Moment;

/// O teto de um nome exibido, em caracteres.
const MAX_NAME_CHARS: usize = 200;

/// O teto de atributos de um nome e de extensões de um certificado. Os reais têm perto de dez.
const MAX_ITEMS: usize = 200;

const COMMON_NAME: &[u8] = &[0x55, 0x04, 0x03];
const ORGANIZATION: &[u8] = &[0x55, 0x04, 0x0A];
const ORGANIZATIONAL_UNIT: &[u8] = &[0x55, 0x04, 0x0B];

const SUBJECT_KEY_ID: &[u8] = &[0x55, 0x1D, 0x0E];
const KEY_USAGE: &[u8] = &[0x55, 0x1D, 0x0F];
const EXTENDED_KEY_USAGE: &[u8] = &[0x55, 0x1D, 0x25];

/// Os usos que se aceitam num certificado de assinar documento, na ordem em que se pergunta por
/// eles.
///
/// São os que o Acrobat aceita e mais o de autenticação de cliente, que na ICP-Brasil é o de
/// muito certificado de pessoa (DOC-ICP-04 §7.1.2.2).
const SIGNING_USAGES: [Usage; 5] = [
    EMAIL_USAGE,
    // Assinatura de documento, da Microsoft.
    Usage {
        id: &[0x2B, 0x06, 0x01, 0x04, 0x01, 0x82, 0x37, 0x0A, 0x03, 0x0C],
        text: "1.3.6.1.4.1.311.10.3.12",
    },
    // Assinatura de documento, do padrão (RFC 9336).
    Usage {
        id: &[0x2B, 0x06, 0x01, 0x05, 0x05, 0x07, 0x03, 0x24],
        text: "1.3.6.1.5.5.7.3.36",
    },
    // Assinatura de PDF, da Adobe.
    Usage {
        id: &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x2F, 0x01, 0x01, 0x05],
        text: "1.2.840.113583.1.1.5",
    },
    CLIENT_USAGE,
];

/// Proteção de e-mail.
pub const EMAIL_USAGE: Usage = Usage {
    id: &[0x2B, 0x06, 0x01, 0x05, 0x05, 0x07, 0x03, 0x04],
    text: "1.3.6.1.5.5.7.3.4",
};

/// Autenticação de cliente.
const CLIENT_USAGE: Usage = Usage {
    id: &[0x2B, 0x06, 0x01, 0x05, 0x05, 0x07, 0x03, 0x02],
    text: "1.3.6.1.5.5.7.3.2",
};

/// Autenticação de servidor. O certificado de um site costuma ter também a de cliente, e quem o
/// emite só confere que a pessoa controla o endereço: ele não diz quem assina.
const SERVER_USAGE: &[u8] = &[0x2B, 0x06, 0x01, 0x05, 0x05, 0x07, 0x03, 0x01];

/// O uso que vale por todos.
pub const ANY_USAGE: &[u8] = &[0x55, 0x1D, 0x25, 0x00];

/// Para que um certificado serve, pelo identificador do uso.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Usage {
    /// O identificador como está no certificado.
    pub id: &'static [u8],
    /// Ele com pontos, como o Windows o recebe.
    pub text: &'static str,
}

/// Um certificado, com o que se consulta dele.
#[derive(Debug, Clone, Copy)]
pub struct Certificate<'a> {
    /// O certificado inteiro.
    pub raw: &'a [u8],
    /// O número de série e o emissor, que juntos o identificam.
    pub serial: &'a [u8],
    pub issuer: Element<'a>,
    pub subject: Element<'a>,
    /// O método com que o emissor assinou este certificado.
    pub signed_with: Algorithm<'a>,
    /// A chave, como o Windows a importa (`SubjectPublicKeyInfo`).
    pub key: Element<'a>,
    pub not_before: Moment,
    pub not_after: Moment,
    pub key_id: Option<&'a [u8]>,
    key_usage: Option<Element<'a>>,
    extended_usage: Option<Element<'a>>,
}

impl<'a> Certificate<'a> {
    /// O certificado em `bytes`, que não tem mais nada.
    pub fn read(bytes: &'a [u8]) -> Result<Self, Malformed> {
        let mut outer = Reader::new(bytes);
        let whole = outer.read(SEQUENCE)?;
        outer.end()?;
        if !whole.is_der() {
            return Err(Malformed);
        }
        let mut parts = whole.inside();
        let mut fields = parts.read(SEQUENCE)?.inside();
        let signed_with = Algorithm::read(&mut parts)?;
        parts.read(BIT_STRING)?;
        parts.end()?;

        // A versão: a 3 tem as extensões, e a 1 não a escreve.
        fields.optional(context(0))?;
        let serial = fields.read(INTEGER)?.content;
        if Algorithm::read(&mut fields)? != signed_with {
            return Err(Malformed);
        }
        let issuer = fields.read(SEQUENCE)?;
        let mut validity = fields.read(SEQUENCE)?.inside();
        let not_before = Moment::read(validity.any()?)?;
        let not_after = Moment::read(validity.any()?)?;
        validity.end()?;
        let subject = fields.read(SEQUENCE)?;
        let key = fields.read(SEQUENCE)?;
        // Os identificadores únicos do emissor e do titular, que ninguém usa.
        fields.optional(crate::der::context_value(1))?;
        fields.optional(crate::der::context_value(2))?;
        let mut certificate = Self {
            raw: whole.raw,
            serial,
            issuer,
            subject,
            signed_with,
            key,
            not_before,
            not_after,
            key_id: None,
            key_usage: None,
            extended_usage: None,
        };
        if let Some(extensions) = fields.optional(context(3))? {
            certificate.read_extensions(extensions)?;
        }
        fields.end()?;
        Ok(certificate)
    }

    fn read_extensions(&mut self, extensions: Element<'a>) -> Result<(), Malformed> {
        let mut outer = extensions.inside();
        let mut extensions = outer.read(SEQUENCE)?.inside();
        outer.end()?;
        let mut key_id = None;
        for _ in 0..MAX_ITEMS {
            if extensions.is_empty() {
                self.key_id = key_id.map(|value: Element<'_>| value.content);
                return Ok(());
            }
            let mut extension = extensions.read(SEQUENCE)?.inside();
            let id = extension.read(OID)?.content;
            extension.optional(BOOLEAN)?;
            let mut value = extension.read(OCTET_STRING)?.inside();
            extension.end()?;
            let (slot, tag) = match id {
                SUBJECT_KEY_ID => (&mut key_id, OCTET_STRING),
                KEY_USAGE => (&mut self.key_usage, BIT_STRING),
                EXTENDED_KEY_USAGE => (&mut self.extended_usage, SEQUENCE),
                _ => continue,
            };
            // A mesma extensão duas vezes é proibida, e diria duas coisas.
            if slot.replace(value.read(tag)?).is_some() {
                return Err(Malformed);
            }
            value.end()?;
        }
        Err(Malformed)
    }

    /// A chave do certificado.
    pub fn key(&self) -> Result<Key, Reason> {
        Key::read(&self.key)
    }

    /// Se o titular é o próprio emissor: uma raiz, ou um certificado que a pessoa fez para si.
    pub fn is_self_issued(&self) -> bool {
        self.issuer.raw == self.subject.raw
    }

    /// Se `moment` cai no prazo.
    pub fn covers(&self, moment: Moment) -> bool {
        (self.not_before..=self.not_after).contains(&moment)
    }

    /// Se a chave serve para um dos usos em `wanted`, os bits da primeira parte da lista. A do
    /// certificado que não diz nada serve para todos.
    fn key_may(&self, wanted: u8) -> bool {
        self.key_usage
            .is_none_or(|usage| usage.content.get(1).is_some_and(|bits| bits & wanted != 0))
    }

    /// Se a chave serve para assinar outros certificados.
    pub fn may_issue(&self) -> bool {
        self.key_may(0b0000_0100)
    }

    /// Os usos do certificado que servem para assinar um documento. Vazio quando ele foi emitido
    /// só para outra coisa.
    pub fn signing_usages(&self) -> Vec<Usage> {
        // Assinatura digital e não repúdio.
        if !self.key_may(0b1100_0000) {
            return Vec::new();
        }
        let declared = self.extended_usage.map(|usage| usages(usage.inside()));
        SIGNING_USAGES
            .iter()
            .filter(|&&usage| {
                declared.as_ref().is_none_or(|declared| {
                    let is_from_site = usage == CLIENT_USAGE && declared.contains(&SERVER_USAGE);
                    (declared.contains(&usage.id) && !is_from_site) || declared.contains(&ANY_USAGE)
                })
            })
            .copied()
            .collect()
    }

    /// O nome do titular, para exibir.
    pub fn subject_name(&self) -> Option<String> {
        display_name(self.subject)
    }

    /// O nome do emissor, para exibir.
    pub fn issuer_name(&self) -> Option<String> {
        display_name(self.issuer)
    }
}

/// Os identificadores de uma lista de usos; a lista que não se lê fica com o que já se leu.
fn usages(mut list: Reader<'_>) -> Vec<&[u8]> {
    std::iter::from_fn(|| list.read(OID).ok().map(|usage| usage.content))
        .take(MAX_ITEMS)
        .collect()
}

/// O nome por que se conhece alguém: o comum; sem ele, o da organização ou o do setor.
fn display_name(name: Element<'_>) -> Option<String> {
    let mut best: [Option<Element<'_>>; 3] = [None; 3];
    let mut groups = name.inside();
    for _ in 0..MAX_ITEMS {
        let Ok(group) = groups.read(SET) else { break };
        let mut attributes = group.inside();
        while let Ok(attribute) = attributes.read(SEQUENCE) {
            let mut attribute = attribute.inside();
            let slot = match attribute.read(OID).ok()?.content {
                COMMON_NAME => 0,
                ORGANIZATION => 1,
                ORGANIZATIONAL_UNIT => 2,
                _ => continue,
            };
            // O último é o mais específico (RFC 5280 §4.1.2.4).
            if let Some(slot) = best.get_mut(slot) {
                *slot = attribute.any().ok();
            }
        }
    }
    best.into_iter().flatten().find_map(text)
}

/// O texto de um atributo, limpo do que confundiria quem o lê.
fn text(value: Element<'_>) -> Option<String> {
    const UTF8: u8 = 0x0C;
    const NUMERIC: u8 = 0x12;
    const PRINTABLE: u8 = 0x13;
    const TELETEX: u8 = 0x14;
    const IA5: u8 = 0x16;
    const BMP: u8 = 0x1E;
    let decoded = match value.tag {
        UTF8 | NUMERIC | PRINTABLE | IA5 => String::from_utf8_lossy(value.content).into_owned(),
        // O padrão é outro, mas o que se grava nele é Latin-1.
        TELETEX => value.content.iter().copied().map(char::from).collect(),
        BMP => {
            let (units, _) = value.content.as_chunks::<2>();
            char::decode_utf16(units.iter().map(|&unit| u16::from_be_bytes(unit)))
                .map(|decoded| decoded.unwrap_or(char::REPLACEMENT_CHARACTER))
                .collect()
        }
        _ => return None,
    };
    let cleaned = clean_text(&decoded);
    match cleaned.char_indices().nth(MAX_NAME_CHARS) {
        Some((cut, _)) => Some(format!("{}…", cleaned.get(..cut)?)),
        None if cleaned.is_empty() => None,
        None => Some(cleaned),
    }
}

#[cfg(test)]
mod tests {
    use super::display_name;
    use crate::der::{Malformed, Reader};

    /// O último byte do identificador, a etiqueta e o texto.
    type Attribute<'a> = (u8, u8, &'a [u8]);

    /// O nome que se mostra de quem tem os atributos dados.
    fn name(attributes: &[Attribute<'_>]) -> Result<Option<String>, Malformed> {
        let element = |tag: u8, content: &[u8]| {
            let length = u8::try_from(content.len()).unwrap_or(u8::MAX);
            assert!(length < 0x80, "o elemento de teste é curto");
            [&[tag, length][..], content].concat()
        };
        let sets: Vec<_> = attributes
            .iter()
            .map(|&(id, tag, text)| {
                let attribute = [element(0x06, &[0x55, 0x04, id]), element(tag, text)].concat();
                element(0x31, &element(0x30, &attribute))
            })
            .collect();
        let bytes = element(0x30, &sets.concat());
        Ok(display_name(Reader::new(&bytes).any()?))
    }

    #[test]
    fn the_name_is_the_common_one_in_any_encoding() -> Result<(), Malformed> {
        let cases: [(&[Attribute<'_>], Option<&str>); 9] = [
            (
                &[(10, 0x0C, b"Empresa"), (3, 0x0C, "Ana Conceição".as_bytes())],
                Some("Ana Conceição"),
            ),
            (&[(3, 0x13, b"AC de Teste"), (3, 0x13, b"Ana Lima")], Some("Ana Lima")),
            (&[(3, 0x14, b"Concei\xE7\xE3o")], Some("Conceição")),
            (&[(3, 0x1E, &[0, b'A', 0, 0xE7])], Some("Aç")),
            (&[(11, 0x0C, b"Setor"), (10, 0x0C, b"Empresa")], Some("Empresa")),
            (&[(3, 0x0C, b"  "), (11, 0x0C, b"Setor")], Some("Setor")),
            // Sem o que inverteria a ordem das letras na tela.
            (&[(3, 0x0C, "Ana\u{202E}  Lima\n".as_bytes())], Some("Ana Lima")),
            (&[(6, 0x13, b"BR")], None),
            (&[(3, 0x03, b"bits")], None),
        ];
        for (at, (attributes, expected)) in cases.into_iter().enumerate() {
            assert_eq!(name(attributes)?.as_deref(), expected, "caso {at}");
        }
        Ok(())
    }
}
