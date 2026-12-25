//! O valor da assinatura: uma mensagem CMS `SignedData` (RFC 5652 §5) separada do conteúdo.
//!
//! O CMS admite muita forma que numa assinatura de PDF só serve para enganar, e aqui elas se
//! recusam em vez de se interpretar:
//!
//! - **um signatário**, nem mais nem menos (ISO 32000-1 §12.8.3.3.1): com dois, "quem assinou"
//!   não tem uma resposta;
//! - **sem conteúdo embutido**: o que se assina é o arquivo, e não uma cópia de outra coisa;
//! - **atributos assinados completos**: os que dizem o tipo do conteúdo e o resumo dele, uma vez
//!   cada;
//! - **sem atributos, só onde o formato os dispensa** ([`Profile::Pkcs7`]). A chave assina então
//!   o conteúdo direto, e nada no que ela assina diz qual das duas formas usou: quem as separa é
//!   [`Covered::fits`];
//! - **sem sobra** depois da mensagem, a não ser os zeros com que se completa o lugar dela.

use pdf_attachments::signatures::Profile;

use crate::Reason;
use crate::algorithm::{Algorithm, Digest};
use crate::certificate::Certificate;
use crate::der::{Element, INTEGER, Malformed, OCTET_STRING, OID, Reader, SEQUENCE, SET, context, context_value};

const SIGNED_DATA: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x07, 0x02];
const DATA: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x07, 0x01];

const CONTENT_TYPE: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x09, 0x03];
const MESSAGE_DIGEST: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x09, 0x04];
const SIGNING_CERTIFICATE: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x09, 0x10, 0x02, 0x0C];
const SIGNING_CERTIFICATE_V2: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x09, 0x10, 0x02, 0x2F];

/// O começo de um PDF (ISO 32000-1 §7.5.2).
const PDF_HEADER: &[u8] = b"%PDF-";

/// O teto de certificados que se leem de uma assinatura. A cadeia tem três ou quatro.
const MAX_CERTIFICATES: usize = 64;

/// O teto de atributos assinados. As assinaturas reais têm menos de dez.
const MAX_ATTRIBUTES: usize = 64;

/// Uma assinatura lida: quem a fez e o que ela diz ter assinado.
#[derive(Debug)]
pub struct Signed<'a> {
    /// O certificado do signatário.
    pub signer: Certificate<'a>,
    /// Os certificados que vieram junto, para montar a cadeia. O do signatário não está aqui.
    pub others: Vec<&'a [u8]>,
    /// O método do resumo do conteúdo.
    pub digest: Digest,
    /// O método da assinatura.
    pub algorithm: Algorithm<'a>,
    /// O que a chave do signatário assina.
    pub covered: Covered<'a>,
    /// A assinatura.
    pub signature: &'a [u8],
}

/// O que a chave do signatário assina (RFC 5652 §5.4).
#[derive(Debug)]
pub enum Covered<'a> {
    /// Os atributos, que por sua vez trazem o resumo do conteúdo.
    Attributes {
        /// Eles, na forma em que se assinam.
        message: Vec<u8>,
        /// O resumo do conteúdo, como o signatário o declarou.
        declared_digest: &'a [u8],
    },
    /// O próprio conteúdo: a mensagem não traz atributos.
    Content,
}

impl Covered<'_> {
    /// Se `content` é um conteúdo que esta forma pode assinar.
    ///
    /// Sem atributos, só o que começa por `%PDF-`. É o que basta para uma assinatura feita numa
    /// forma nunca valer na outra: os atributos se assinam sempre em DER, como um `SET`, cujo
    /// primeiro byte é `0x31`; o conteúdo aceito sem eles começa sempre por `0x25`, o `%`.
    /// Nenhuma sequência de bytes é as duas coisas, e a assinatura prova uma sequência só.
    ///
    /// Com atributos não há o que exigir do conteúdo: o que se assina é o `SET`.
    pub fn fits(&self, content: &[&[u8]]) -> bool {
        match self {
            Self::Attributes { .. } => true,
            Self::Content => content.first().is_some_and(|start| start.starts_with(PDF_HEADER)),
        }
    }
}

/// Lê o CMS de `value`, que segue as regras de `profile`.
pub fn read(value: &[u8], profile: Profile) -> Result<Signed<'_>, Reason> {
    let mut reader = Reader::new(value);
    let mut outer = reader.read(SEQUENCE)?.inside();
    if reader.rest().iter().any(|&byte| byte != 0) {
        return Err(Reason::Malformed);
    }
    if outer.read(OID)?.content != SIGNED_DATA {
        return Err(Reason::Malformed);
    }
    let mut wrapped = outer.read(context(0))?.inside();
    outer.end()?;
    let mut fields = wrapped.read(SEQUENCE)?.inside();
    wrapped.end()?;

    fields.read(INTEGER)?;
    fields.read(SET)?;
    let mut content = fields.read(SEQUENCE)?.inside();
    if content.read(OID)?.content != DATA {
        return Err(Reason::Malformed);
    }
    // O que sobrar aqui é o conteúdo embutido.
    content.end()?;
    let certificates = fields.optional(context(0))?;
    fields.optional(context(1))?;
    let mut signers = fields.read(SET)?.inside();
    fields.end()?;
    let mut signer = signers.read(SEQUENCE)?.inside();
    signers.end()?;
    read_signer(&mut signer, certificates, profile)
}

/// O `SignerInfo` (RFC 5652 §5.3).
fn read_signer<'a>(
    fields: &mut Reader<'a>,
    certificates: Option<Element<'a>>,
    profile: Profile,
) -> Result<Signed<'a>, Reason> {
    fields.read(INTEGER)?;
    let id = fields.any()?;
    let digest = Algorithm::read(fields)?;
    let attributes = fields.optional(context(0))?;
    let algorithm = Algorithm::read(fields)?;
    let signature = fields.read(OCTET_STRING)?.content;
    // Os atributos sem assinatura, como o carimbo de tempo: ninguém responde por eles aqui.
    fields.optional(context(1))?;
    fields.end()?;

    let (signer, others) = find_signer(id, certificates)?;
    let digest = Digest::of(digest)?;
    let covered = match (attributes, profile) {
        (Some(attributes), _) => {
            let attributes = Attributes::read(attributes)?;
            if attributes.declared_digest.len() != digest.size() {
                return Err(Reason::Malformed);
            }
            attributes.check_certificate(&signer, profile)?;
            Covered::Attributes {
                message: attributes.message,
                declared_digest: attributes.declared_digest,
            }
        }
        (None, Profile::Pkcs7) => Covered::Content,
        // O certificado de quem assina é um dos atributos, e este perfil obriga a dizê-lo.
        (None, Profile::Cades) => return Err(Reason::Malformed),
    };
    Ok(Signed {
        signer,
        others,
        digest,
        algorithm,
        covered,
        signature,
    })
}

/// O certificado que `id` (`SignerIdentifier`) aponta, e os outros.
fn find_signer<'a>(
    id: Element<'a>,
    certificates: Option<Element<'a>>,
) -> Result<(Certificate<'a>, Vec<&'a [u8]>), Reason> {
    let mut list = certificates.ok_or(Reason::NoCertificate)?.inside();
    let mut found: Option<Certificate<'a>> = None;
    let mut others = Vec::new();
    for _ in 0..MAX_CERTIFICATES {
        if list.is_empty() {
            break;
        }
        let entry = list.any()?;
        // As outras formas de credencial não identificam quem assina.
        if entry.tag != SEQUENCE {
            continue;
        }
        let Ok(certificate) = Certificate::read(entry.raw) else {
            continue;
        };
        if !is_identified(&certificate, id)? {
            others.push(certificate.raw);
        } else if found
            .replace(certificate)
            .is_some_and(|other| other.raw != certificate.raw)
        {
            // Dois certificados com a mesma identidade: não há como saber de quem é.
            return Err(Reason::Malformed);
        }
    }
    Ok((found.ok_or(Reason::NoCertificate)?, others))
}

/// Se `id` aponta `certificate`: pelo emissor e o número de série, ou pela chave.
fn is_identified(certificate: &Certificate<'_>, id: Element<'_>) -> Result<bool, Malformed> {
    if id.tag == context_value(0) {
        return Ok(certificate.key_id == Some(id.content));
    }
    if id.tag != SEQUENCE {
        return Err(Malformed);
    }
    let mut inside = id.inside();
    let issuer = inside.read(SEQUENCE)?;
    let serial = inside.read(INTEGER)?;
    inside.end()?;
    Ok(issuer.raw == certificate.issuer.raw && serial.content == certificate.serial)
}

/// O que os atributos assinados dizem.
struct Attributes<'a> {
    message: Vec<u8>,
    declared_digest: &'a [u8],
    signing_certificate: Option<Element<'a>>,
    /// Se há a forma antiga do atributo acima, que usa o SHA-1.
    has_old_signing_certificate: bool,
}

impl<'a> Attributes<'a> {
    fn read(attributes: Element<'a>) -> Result<Self, Reason> {
        if !attributes.is_der() {
            return Err(Reason::Malformed);
        }
        let mut content_type = None;
        let mut declared_digest = None;
        let mut signing_certificate = None;
        let mut old_signing_certificate = None;
        let mut list = attributes.inside();
        for _ in 0..MAX_ATTRIBUTES {
            if list.is_empty() {
                break;
            }
            let mut attribute = list.read(SEQUENCE)?.inside();
            let slot = match attribute.read(OID)?.content {
                CONTENT_TYPE => &mut content_type,
                MESSAGE_DIGEST => &mut declared_digest,
                SIGNING_CERTIFICATE => &mut old_signing_certificate,
                SIGNING_CERTIFICATE_V2 => &mut signing_certificate,
                _ => continue,
            };
            let mut values = attribute.read(SET)?.inside();
            attribute.end()?;
            let value = values.any()?;
            values.end()?;
            // O atributo repetido diria duas coisas.
            if slot.replace(value).is_some() {
                return Err(Reason::Malformed);
            }
        }
        list.end()?;
        let has_data = content_type.is_some_and(|value| value.tag == OID && value.content == DATA);
        let declared_digest = declared_digest.filter(|value| value.tag == OCTET_STRING && has_data);
        // A assinatura é sobre a forma `SET OF` deles, e não sobre a que vai na mensagem (§5.4).
        let mut message = attributes.raw.to_vec();
        if let Some(tag) = message.first_mut() {
            *tag = SET;
        }
        Ok(Self {
            message,
            declared_digest: declared_digest.ok_or(Reason::Malformed)?.content,
            signing_certificate,
            has_old_signing_certificate: old_signing_certificate.is_some(),
        })
    }

    /// Se o certificado é o que o signatário declarou usar (RFC 5035). O perfil europeu obriga a
    /// dizê-lo.
    fn check_certificate(&self, signer: &Certificate<'_>, profile: Profile) -> Result<(), Reason> {
        let Some(declared) = self.signing_certificate else {
            return match (profile, self.has_old_signing_certificate) {
                (Profile::Pkcs7, _) => Ok(()),
                (Profile::Cades, true) => Err(Reason::WeakAlgorithm),
                (Profile::Cades, false) => Err(Reason::Malformed),
            };
        };
        if declared.tag != SEQUENCE {
            return Err(Reason::Malformed);
        }
        // O primeiro da lista é o de quem assinou.
        let mut first = declared.inside().read(SEQUENCE)?.inside().read(SEQUENCE)?.inside();
        let hash = first.any()?;
        let (digest, hash) = if hash.tag == SEQUENCE {
            (
                Digest::of(Algorithm::read(&mut Reader::new(hash.raw))?)?,
                first.read(OCTET_STRING)?,
            )
        } else {
            (Digest::Sha256, hash)
        };
        if hash.tag == OCTET_STRING && hash.content == digest.compute_short(signer.raw) {
            Ok(())
        } else {
            Err(Reason::Malformed)
        }
    }
}
