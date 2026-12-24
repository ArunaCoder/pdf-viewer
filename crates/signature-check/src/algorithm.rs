//! Os métodos de resumo e de assinatura, e quais deles ainda provam alguma coisa.

use std::time::Instant;

use sha2::digest::Update;
use sha2::{Digest as _, Sha256, Sha384, Sha512};

use crate::Reason;
use crate::der::{Element, INTEGER, Malformed, NULL, OID, Reader, SEQUENCE, context};

/// O quanto se resume entre duas olhadas no relógio.
const CHUNK_BYTES: usize = 1024 * 1024;

/// O menor módulo RSA que se aceita, o piso do NIST e da ICP-Brasil.
pub const MIN_RSA_BITS: usize = 2048;

/// Os identificadores de método, com o nome que o padrão lhes dá.
mod oid {
    pub const RSA: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x01, 0x01];
    pub const RSA_MD2: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x01, 0x02];
    pub const RSA_MD5: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x01, 0x04];
    pub const RSA_SHA1: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x01, 0x05];
    pub const RSA_PSS: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x01, 0x0A];
    pub const RSA_SHA256: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x01, 0x0B];
    pub const RSA_SHA384: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x01, 0x0C];
    pub const RSA_SHA512: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x01, 0x0D];
    pub const MGF1: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x01, 0x08];
    pub const DSA_SHA1: &[u8] = &[0x2A, 0x86, 0x48, 0xCE, 0x38, 0x04, 0x03];
    pub const ECDSA_SHA1: &[u8] = &[0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x04, 0x01];
    pub const ECDSA_SHA256: &[u8] = &[0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x04, 0x03, 0x02];
    pub const ECDSA_SHA384: &[u8] = &[0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x04, 0x03, 0x03];
    pub const ECDSA_SHA512: &[u8] = &[0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x04, 0x03, 0x04];
    pub const EC_KEY: &[u8] = &[0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x02, 0x01];
    pub const P256: &[u8] = &[0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x03, 0x01, 0x07];
    pub const P384: &[u8] = &[0x2B, 0x81, 0x04, 0x00, 0x22];
    pub const P521: &[u8] = &[0x2B, 0x81, 0x04, 0x00, 0x23];
    pub const MD2: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x02, 0x02];
    pub const MD4: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x02, 0x04];
    pub const MD5: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x02, 0x05];
    pub const SHA1: &[u8] = &[0x2B, 0x0E, 0x03, 0x02, 0x1A];
    pub const SHA256: &[u8] = &[0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01];
    pub const SHA384: &[u8] = &[0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x02];
    pub const SHA512: &[u8] = &[0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x03];
}

/// Um método com o parâmetro dele (`AlgorithmIdentifier`, RFC 5280 §4.1.1.2).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Algorithm<'a> {
    id: &'a [u8],
    parameters: Option<Element<'a>>,
}

impl<'a> Algorithm<'a> {
    pub fn read(reader: &mut Reader<'a>) -> Result<Self, Malformed> {
        let mut inside = reader.read(SEQUENCE)?.inside();
        let id = inside.read(OID)?.content;
        let parameters = if inside.is_empty() { None } else { Some(inside.any()?) };
        inside.end()?;
        Ok(Self { id, parameters })
    }

    /// Se o método não prova mais nada: os que usam MD2, MD4, MD5 ou SHA-1, para os quais se
    /// sabe fazer dois conteúdos com o mesmo resumo.
    pub fn is_broken(&self) -> bool {
        [
            oid::MD2,
            oid::MD4,
            oid::MD5,
            oid::SHA1,
            oid::RSA_MD2,
            oid::RSA_MD5,
            oid::RSA_SHA1,
            oid::DSA_SHA1,
            oid::ECDSA_SHA1,
        ]
        .contains(&self.id)
            // Sem parâmetro, o PSS usa o SHA-1 (RFC 4055 §3.1).
            || (self.id == oid::RSA_PSS && pss_digest(*self).is_ok_and(|digest| digest.is_broken()))
    }

    /// Se o parâmetro não diz nada, como manda o padrão dos métodos que não têm um.
    fn has_no_parameters(&self) -> bool {
        self.parameters
            .is_none_or(|value| value.tag == NULL && value.content.is_empty())
    }
}

/// O método de resumo.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Digest {
    /// SHA-256.
    Sha256,
    /// SHA-384.
    Sha384,
    /// SHA-512.
    Sha512,
}

impl Digest {
    pub(crate) fn of(algorithm: Algorithm<'_>) -> Result<Self, Reason> {
        if algorithm.is_broken() {
            return Err(Reason::WeakAlgorithm);
        }
        let digest = match algorithm.id {
            oid::SHA256 => Self::Sha256,
            oid::SHA384 => Self::Sha384,
            oid::SHA512 => Self::Sha512,
            _ => return Err(Reason::UnsupportedAlgorithm),
        };
        if algorithm.has_no_parameters() {
            Ok(digest)
        } else {
            Err(Reason::Malformed)
        }
    }

    /// O tamanho do resumo, em bytes.
    pub(crate) const fn size(self) -> usize {
        match self {
            Self::Sha256 => 32,
            Self::Sha384 => 48,
            Self::Sha512 => 64,
        }
    }

    /// O resumo de um dado pequeno, como um certificado.
    pub(crate) fn compute_short(self, bytes: &[u8]) -> Vec<u8> {
        match self {
            Self::Sha256 => Sha256::digest(bytes).to_vec(),
            Self::Sha384 => Sha384::digest(bytes).to_vec(),
            Self::Sha512 => Sha512::digest(bytes).to_vec(),
        }
    }

    /// O resumo de `parts`, em ordem; [`Reason::TimedOut`] se o prazo acabar antes.
    pub(crate) fn compute(self, parts: &[&[u8]], deadline: Instant) -> Result<Vec<u8>, Reason> {
        match self {
            Self::Sha256 => digest_of::<Sha256>(parts, deadline),
            Self::Sha384 => digest_of::<Sha384>(parts, deadline),
            Self::Sha512 => digest_of::<Sha512>(parts, deadline),
        }
    }
}

fn digest_of<D: sha2::Digest + Update>(parts: &[&[u8]], deadline: Instant) -> Result<Vec<u8>, Reason> {
    let mut digest = D::new();
    for chunk in parts.iter().flat_map(|part| part.chunks(CHUNK_BYTES)) {
        if Instant::now() >= deadline {
            return Err(Reason::TimedOut);
        }
        Update::update(&mut digest, chunk);
    }
    Ok(digest.finalize().to_vec())
}

/// A curva de uma chave ECDSA.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Curve {
    /// NIST P-256.
    P256,
    /// NIST P-384.
    P384,
    /// NIST P-521.
    P521,
}

impl Curve {
    /// O tamanho de cada metade da assinatura, em bytes.
    const fn size(self) -> usize {
        match self {
            Self::P256 => 32,
            Self::P384 => 48,
            Self::P521 => 66,
        }
    }
}

/// O que a chave de um certificado é.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Key {
    /// RSA, com o tamanho do módulo em bits.
    Rsa {
        /// O tamanho do módulo.
        bits: usize,
    },
    /// Curva elíptica.
    Ec(Curve),
}

impl Key {
    /// A chave de um `SubjectPublicKeyInfo` (RFC 5280 §4.1.2.7).
    pub fn read(info: &Element<'_>) -> Result<Self, Reason> {
        let mut inside = info.inside();
        let algorithm = Algorithm::read(&mut inside)?;
        let key = inside.read(crate::der::BIT_STRING)?;
        inside.end()?;
        // O primeiro byte diz quantos bits sobram no último: numa chave, nenhum.
        let key = key.content.strip_prefix(&[0]).ok_or(Reason::Malformed)?;
        match (algorithm.id, algorithm.parameters) {
            (oid::RSA, _) if algorithm.has_no_parameters() => {
                let mut outer = Reader::new(key);
                let mut numbers = outer.read(SEQUENCE)?.inside();
                outer.end()?;
                let modulus = numbers.read(INTEGER)?.content;
                Ok(Self::Rsa { bits: bits(modulus) })
            }
            (oid::EC_KEY, Some(Element { tag: OID, content, .. })) => match content {
                oid::P256 => Ok(Self::Ec(Curve::P256)),
                oid::P384 => Ok(Self::Ec(Curve::P384)),
                oid::P521 => Ok(Self::Ec(Curve::P521)),
                _ => Err(Reason::UnsupportedAlgorithm),
            },
            _ => Err(Reason::UnsupportedAlgorithm),
        }
    }

    /// Se a chave é curta demais para provar alguma coisa.
    pub const fn is_weak(self) -> bool {
        matches!(self, Self::Rsa { bits } if bits < MIN_RSA_BITS)
    }
}

/// O tamanho de um inteiro positivo, em bits.
fn bits(number: &[u8]) -> usize {
    let zeros = number
        .iter()
        .map(|byte| byte.leading_zeros())
        .take_while(|&zeros| zeros == 8)
        .count();
    number.get(zeros..).unwrap_or_default().first().map_or(0, |first| {
        (number.len() - zeros) * 8 - usize::try_from(first.leading_zeros()).unwrap_or(0)
    })
}

/// O método com que se confere uma assinatura.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scheme {
    /// RSA com o preenchimento PKCS #1 v1.5.
    RsaPkcs1(Digest),
    /// RSA com o preenchimento PSS, e o tempero do tamanho do resumo.
    RsaPss(Digest),
    /// ECDSA, com a curva e o resumo do mesmo porte.
    Ecdsa(Curve),
}

impl Scheme {
    /// O método que `algorithm` declara, se ele combina com o resumo e com a chave.
    pub(crate) fn of(algorithm: Algorithm<'_>, digest: Digest, key: Key) -> Result<Self, Reason> {
        if algorithm.is_broken() || key.is_weak() {
            return Err(Reason::WeakAlgorithm);
        }
        let (scheme, declared) = match (algorithm.id, key) {
            // O resumo é o que o signatário declara à parte (RFC 3370 §3.2).
            (oid::RSA, Key::Rsa { .. }) => (Self::RsaPkcs1(digest), digest),
            (oid::RSA_SHA256, Key::Rsa { .. }) => (Self::RsaPkcs1(digest), Digest::Sha256),
            (oid::RSA_SHA384, Key::Rsa { .. }) => (Self::RsaPkcs1(digest), Digest::Sha384),
            (oid::RSA_SHA512, Key::Rsa { .. }) => (Self::RsaPkcs1(digest), Digest::Sha512),
            (oid::RSA_PSS, Key::Rsa { .. }) => (Self::RsaPss(digest), Digest::of(pss_digest(algorithm)?)?),
            (oid::ECDSA_SHA256, Key::Ec(curve)) => (Self::Ecdsa(curve), Digest::Sha256),
            (oid::ECDSA_SHA384, Key::Ec(curve)) => (Self::Ecdsa(curve), Digest::Sha384),
            (oid::ECDSA_SHA512, Key::Ec(curve)) => (Self::Ecdsa(curve), Digest::Sha512),
            _ => return Err(Reason::UnsupportedAlgorithm),
        };
        if declared != digest {
            return Err(Reason::Malformed);
        }
        match scheme {
            Self::RsaPss(_) if !has_plain_pss_parameters(algorithm, digest) => Err(Reason::UnsupportedAlgorithm),
            Self::Ecdsa(curve) if curve.size().min(64) != digest.size() => Err(Reason::UnsupportedAlgorithm),
            Self::RsaPss(_) => Ok(scheme),
            _ if algorithm.has_no_parameters() => Ok(scheme),
            _ => Err(Reason::Malformed),
        }
    }

    /// O valor da assinatura na forma que a conta espera: o RSA, do tamanho exato do módulo; o
    /// ECDSA, com os dois números lado a lado em vez do par ASN.1.
    pub(crate) fn plain_signature(self, signature: &[u8], key: Key) -> Result<Vec<u8>, Reason> {
        match (self, key) {
            (Self::Ecdsa(curve), _) => {
                let mut outer = Reader::new(signature);
                let mut numbers = outer.read(SEQUENCE)?.inside();
                outer.end()?;
                let pair = [numbers.read(INTEGER)?, numbers.read(INTEGER)?];
                numbers.end()?;
                let mut plain = Vec::with_capacity(curve.size() * 2);
                for number in pair {
                    let digits = positive(number.content)?;
                    let padding = curve.size().checked_sub(digits.len()).ok_or(Reason::Malformed)?;
                    plain.resize(plain.len() + padding, 0);
                    plain.extend_from_slice(digits);
                }
                Ok(plain)
            }
            (_, Key::Rsa { bits }) if signature.len() == bits.div_ceil(8) => Ok(signature.to_vec()),
            _ => Err(Reason::Malformed),
        }
    }
}

/// Um inteiro positivo sem o zero que a DER põe na frente para ele não parecer negativo.
fn positive(number: &[u8]) -> Result<&[u8], Reason> {
    match number {
        [0, rest @ ..] if !rest.is_empty() => Ok(rest),
        [first, ..] if *first & 0x80 == 0 => Ok(number),
        _ => Err(Reason::Malformed),
    }
}

/// O resumo que os parâmetros do PSS declaram.
fn pss_digest(algorithm: Algorithm<'_>) -> Result<Algorithm<'_>, Malformed> {
    let declared = algorithm
        .parameters
        .map(|parameters| parameters.inside().optional(context(0)))
        .transpose()?
        .flatten();
    let Some(declared) = declared else {
        return Ok(Algorithm {
            id: oid::SHA1,
            parameters: None,
        });
    };
    let mut inside = declared.inside();
    let digest = Algorithm::read(&mut inside)?;
    inside.end()?;
    Ok(digest)
}

/// Se os parâmetros do PSS são os que todo programa grava e a conta do sistema aceita: o mesmo
/// resumo nas duas metades, o tempero do tamanho dele e o fim padrão (RFC 4055 §3.1).
fn has_plain_pss_parameters(algorithm: Algorithm<'_>, digest: Digest) -> bool {
    let read = || {
        let mut inside = algorithm.parameters.ok_or(Malformed)?.inside();
        inside.read(context(0))?;
        let mut mask = inside.read(context(1))?.inside();
        let mask = Algorithm::read(&mut mask)?;
        let salt = inside.read(context(2))?.inside().read(INTEGER)?.content;
        let trailer = inside.optional(context(3))?;
        inside.end()?;
        let mask_digest = match mask {
            Algorithm {
                id: oid::MGF1,
                parameters: Some(parameters),
            } => Algorithm::read(&mut Reader::new(parameters.raw))?,
            _ => return Err(Malformed),
        };
        let has_plain_trailer = trailer.is_none_or(|trailer| trailer.content == [INTEGER, 1, 1]);
        Ok((mask_digest, salt, has_plain_trailer))
    };
    read().is_ok_and(|(mask_digest, salt, has_plain_trailer)| {
        Digest::of(mask_digest) == Ok(digest)
            && matches!(salt, &[length] if usize::from(length) == digest.size())
            && has_plain_trailer
    })
}

#[cfg(test)]
mod tests {
    use super::{Algorithm, Curve, Digest, Key, Scheme, bits, oid};
    use crate::Reason;
    use crate::der::{Element, INTEGER, Malformed, NULL, OID, Reader, SEQUENCE, context};

    /// O identificador e o parâmetro do método, o resumo, a chave e o que se conclui.
    type Case<'a> = (&'a [u8], &'a [u8], Digest, Key, Result<Scheme, Reason>);

    const RSA: Key = Key::Rsa { bits: 2048 };
    const NOTHING: &[u8] = &[NULL, 0];

    fn element(tag: u8, parts: &[&[u8]]) -> Vec<u8> {
        let content = parts.concat();
        let length = u8::try_from(content.len()).unwrap_or(u8::MAX);
        assert!(length < 0x80, "o elemento de teste é curto");
        [&[tag, length][..], &content].concat()
    }

    fn method(id: &[u8], parameters: &[u8]) -> Vec<u8> {
        element(SEQUENCE, &[&element(OID, &[id]), parameters])
    }

    fn read(bytes: &[u8]) -> Result<Algorithm<'_>, Malformed> {
        Algorithm::read(&mut Reader::new(bytes))
    }

    fn scheme(bytes: &[u8], digest: Digest, key: Key) -> Result<Scheme, Reason> {
        Scheme::of(read(bytes)?, digest, key)
    }

    /// Os parâmetros do PSS: o resumo, o da máscara, o tempero e o fim.
    fn pss(digest: &[u8], mask: &[u8], salt: u8, trailer: &[u8]) -> Vec<u8> {
        let parameters = element(
            SEQUENCE,
            &[
                &element(context(0), &[&method(digest, NOTHING)]),
                &element(context(1), &[&method(oid::MGF1, &method(mask, NOTHING))]),
                &element(context(2), &[&[INTEGER, 1, salt]]),
                trailer,
            ],
        );
        method(oid::RSA_PSS, &parameters)
    }

    #[test]
    fn the_method_must_agree_with_the_digest_and_the_key() {
        let cases: [Case<'_>; 14] = [
            (
                oid::RSA,
                NOTHING,
                Digest::Sha512,
                RSA,
                Ok(Scheme::RsaPkcs1(Digest::Sha512)),
            ),
            (
                oid::RSA_SHA256,
                NOTHING,
                Digest::Sha256,
                RSA,
                Ok(Scheme::RsaPkcs1(Digest::Sha256)),
            ),
            (
                oid::RSA_SHA256,
                &[],
                Digest::Sha256,
                RSA,
                Ok(Scheme::RsaPkcs1(Digest::Sha256)),
            ),
            (oid::RSA_SHA256, NOTHING, Digest::Sha512, RSA, Err(Reason::Malformed)),
            (
                oid::RSA_SHA256,
                &[INTEGER, 1, 5],
                Digest::Sha256,
                RSA,
                Err(Reason::Malformed),
            ),
            (oid::RSA_SHA1, NOTHING, Digest::Sha256, RSA, Err(Reason::WeakAlgorithm)),
            (oid::RSA_MD5, NOTHING, Digest::Sha256, RSA, Err(Reason::WeakAlgorithm)),
            (
                oid::RSA,
                NOTHING,
                Digest::Sha256,
                Key::Rsa { bits: 2047 },
                Err(Reason::WeakAlgorithm),
            ),
            (
                oid::RSA,
                NOTHING,
                Digest::Sha256,
                Key::Ec(Curve::P256),
                Err(Reason::UnsupportedAlgorithm),
            ),
            (
                oid::ECDSA_SHA256,
                &[],
                Digest::Sha256,
                Key::Ec(Curve::P256),
                Ok(Scheme::Ecdsa(Curve::P256)),
            ),
            (
                oid::ECDSA_SHA512,
                &[],
                Digest::Sha512,
                Key::Ec(Curve::P521),
                Ok(Scheme::Ecdsa(Curve::P521)),
            ),
            // O Windows só confere a curva com o resumo do mesmo porte.
            (
                oid::ECDSA_SHA256,
                &[],
                Digest::Sha256,
                Key::Ec(Curve::P384),
                Err(Reason::UnsupportedAlgorithm),
            ),
            (
                oid::ECDSA_SHA1,
                &[],
                Digest::Sha256,
                Key::Ec(Curve::P256),
                Err(Reason::WeakAlgorithm),
            ),
            (
                oid::ECDSA_SHA256,
                &[],
                Digest::Sha256,
                RSA,
                Err(Reason::UnsupportedAlgorithm),
            ),
        ];
        for (at, (id, parameters, digest, key, expected)) in cases.into_iter().enumerate() {
            assert_eq!(scheme(&method(id, parameters), digest, key), expected, "caso {at}");
        }
    }

    #[test]
    fn only_the_plain_pss_is_accepted() {
        let plain = Ok(Scheme::RsaPss(Digest::Sha256));
        for (case, bytes, expected) in [
            ("comum", pss(oid::SHA256, oid::SHA256, 32, &[]), plain),
            (
                "com o fim escrito",
                pss(oid::SHA256, oid::SHA256, 32, &[0xA3, 3, INTEGER, 1, 1]),
                plain,
            ),
            (
                "com outro fim",
                pss(oid::SHA256, oid::SHA256, 32, &[0xA3, 3, INTEGER, 1, 2]),
                Err(Reason::UnsupportedAlgorithm),
            ),
            (
                "com outro tempero",
                pss(oid::SHA256, oid::SHA256, 20, &[]),
                Err(Reason::UnsupportedAlgorithm),
            ),
            (
                "com a máscara fraca",
                pss(oid::SHA256, oid::SHA1, 32, &[]),
                Err(Reason::UnsupportedAlgorithm),
            ),
            (
                "com outro resumo",
                pss(oid::SHA512, oid::SHA512, 64, &[]),
                Err(Reason::Malformed),
            ),
            (
                "com o resumo fraco",
                pss(oid::SHA1, oid::SHA1, 20, &[]),
                Err(Reason::WeakAlgorithm),
            ),
            // Sem nada escrito, vale o SHA-1.
            ("sem parâmetros", method(oid::RSA_PSS, &[]), Err(Reason::WeakAlgorithm)),
            (
                "com eles vazios",
                method(oid::RSA_PSS, &[SEQUENCE, 0]),
                Err(Reason::WeakAlgorithm),
            ),
        ] {
            assert_eq!(scheme(&bytes, Digest::Sha256, RSA), expected, "{case}");
        }
    }

    #[test]
    fn the_digests_of_old_methods_are_refused_and_not_computed() -> Result<(), Malformed> {
        let digest = |id: &[u8]| Ok::<_, Malformed>(Digest::of(read(&method(id, NOTHING))?));
        assert_eq!(digest(oid::SHA384)?, Ok(Digest::Sha384));
        for id in [oid::MD2, oid::MD4, oid::MD5, oid::SHA1] {
            assert_eq!(digest(id)?, Err(Reason::WeakAlgorithm));
        }
        assert_eq!(digest(&[0x2A])?, Err(Reason::UnsupportedAlgorithm));
        Ok(())
    }

    #[test]
    fn the_key_says_its_kind_and_size() -> Result<(), Malformed> {
        let read = |bytes: &[u8]| -> Result<_, Malformed> {
            let info: Element<'_> = Reader::new(bytes).any()?;
            Ok(Key::read(&info))
        };
        let curve = |id: &[u8]| {
            element(
                SEQUENCE,
                &[&method(oid::EC_KEY, &element(OID, &[id])), &[0x03, 2, 0, 4]],
            )
        };
        assert_eq!(read(&curve(oid::P384))?, Ok(Key::Ec(Curve::P384)));
        assert_eq!(read(&curve(&[0x2B, 0x24]))?, Err(Reason::UnsupportedAlgorithm));
        let number = element(
            0x03,
            &[&[0], &element(SEQUENCE, &[&[INTEGER, 3, 0, 0x81, 1], &[INTEGER, 1, 3]])],
        );
        assert_eq!(
            read(&element(SEQUENCE, &[&method(oid::RSA, NOTHING), &number]))?,
            Ok(Key::Rsa { bits: 16 })
        );
        assert_eq!([bits(&[]), bits(&[0]), bits(&[0, 1]), bits(&[1, 0])], [0, 0, 1, 9]);
        Ok(())
    }

    #[test]
    fn the_signature_takes_the_shape_the_system_expects() {
        let scheme = Scheme::Ecdsa(Curve::P256);
        let key = Key::Ec(Curve::P256);
        let short = element(SEQUENCE, &[&[INTEGER, 1, 7], &[INTEGER, 2, 0, 0x80]]);
        let mut expected = [0; 64];
        expected[31] = 7;
        expected[63] = 0x80;
        assert_eq!(scheme.plain_signature(&short, key), Ok(expected.to_vec()));
        for (case, bytes) in [
            ("negativo", element(SEQUENCE, &[&[INTEGER, 1, 0x80], &[INTEGER, 1, 7]])),
            ("vazio", element(SEQUENCE, &[&[INTEGER, 0], &[INTEGER, 1, 7]])),
            ("um só", element(SEQUENCE, &[&[INTEGER, 1, 7]])),
            (
                "três",
                element(SEQUENCE, &[&[INTEGER, 1, 7], &[INTEGER, 1, 7], &[INTEGER, 1, 7]]),
            ),
            (
                "grande",
                element(SEQUENCE, &[&element(INTEGER, &[&[1; 33]]), &[INTEGER, 1, 7]]),
            ),
            ("com sobra", [short, vec![0]].concat()),
        ] {
            assert_eq!(scheme.plain_signature(&bytes, key), Err(Reason::Malformed), "{case}");
        }

        let scheme = Scheme::RsaPkcs1(Digest::Sha256);
        assert_eq!(scheme.plain_signature(&[1; 256], RSA), Ok(vec![1; 256]));
        for length in [0, 255, 257] {
            assert_eq!(scheme.plain_signature(&vec![1; length], RSA), Err(Reason::Malformed));
        }
    }
}
