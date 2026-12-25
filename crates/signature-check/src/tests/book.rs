//! Um sistema de mentira, que faz a conta do RSA como no livro e segue a cadeia até a raiz de
//! teste. É com ele que as regras se testam em qualquer máquina.

use std::cell::RefCell;
use std::collections::HashMap;
use std::error::Error;

use crate::algorithm::{Digest, Scheme};
use crate::certificate::Certificate;
use crate::der::{BIT_STRING, INTEGER, Malformed, Reader, SEQUENCE};
use crate::moment::Moment;
use crate::platform::{Chain, ChainRequest, ChainStatus, Message, Platform, Roots, Unavailable};

/// O que se responde da cadeia, para cada uso.
pub type Answers = fn(&str) -> ChainStatus;

/// Uma resposta pronta, em vez de a cadeia se seguir: a de cada uso, e o último certificado dela.
pub type Told = (Answers, &'static [u8]);

pub struct Book {
    /// O que se responde, para cada uso, da cadeia que chega à raiz.
    status: Answers,
    /// A raiz de teste.
    root: Vec<u8>,
    /// Se a cadeia traz o certificado perguntado.
    pub has_signer: bool,
    /// A resposta pronta das raízes do sistema.
    pub system: Option<Told>,
    /// A das raízes do app.
    pub ours: Option<Told>,
    /// O que se perguntou às raízes do sistema: o uso e o dia.
    pub asked: RefCell<Vec<(String, Moment)>>,
    /// O mesmo, do que se perguntou às do app.
    pub asked_ours: RefCell<Vec<(String, Moment)>>,
    /// Os métodos que chegaram à conta.
    pub schemes: RefCell<Vec<(Scheme, usize)>>,
    /// As contas já feitas: a mesma assinatura se confere milhares de vezes.
    known: RefCell<HashMap<[Vec<u8>; 3], bool>>,
}

impl Book {
    pub fn new(status: Answers) -> Result<Self, Box<dyn Error>> {
        Ok(Self {
            status,
            root: super::sample("root.cer")?,
            has_signer: true,
            system: None,
            ours: None,
            asked: RefCell::default(),
            asked_ours: RefCell::default(),
            schemes: RefCell::default(),
            known: RefCell::default(),
        })
    }

    pub fn trusting() -> Result<Self, Box<dyn Error>> {
        Self::new(|_| ChainStatus::Trusted)
    }

    fn is_signed(&self, digest: Digest, key: &[u8], hash: &[u8], signature: &[u8]) -> Result<bool, Malformed> {
        let question = [key, hash, signature].map(<[u8]>::to_vec);
        if let Some(&answer) = self.known.borrow().get(&question) {
            return Ok(answer);
        }
        let answer = verifies(digest, key, hash, signature)?;
        self.known.borrow_mut().insert(question, answer);
        Ok(answer)
    }

    /// Os emissores de `certificate`, e se a cadeia chega a uma das `roots` sem um elo que não
    /// bata.
    fn links(
        &self,
        certificate: &[u8],
        others: &[&[u8]],
        roots: &[&[u8]],
    ) -> Result<(Vec<Vec<u8>>, Option<ChainStatus>), Malformed> {
        let mut links = Vec::new();
        let mut link = Certificate::read(certificate)?;
        while !link.is_self_issued() {
            let issuer = others
                .iter()
                .chain(roots)
                .copied()
                .filter_map(|other| Certificate::read(other).ok())
                .find(|other| other.subject.raw == link.issuer.raw);
            let Some(issuer) = issuer else {
                return Ok((links, Some(ChainStatus::Unknown)));
            };
            let mut parts = Reader::new(link.raw).read(SEQUENCE)?.inside();
            let hash = Digest::Sha256.compute_short(parts.read(SEQUENCE)?.raw);
            parts.read(SEQUENCE)?;
            let signature = parts.read(BIT_STRING)?.content.get(1..).ok_or(Malformed)?;
            // Os certificados de teste usam o SHA-256, menos o que é antigo de propósito.
            if !link.signed_with.is_broken() && !self.is_signed(Digest::Sha256, issuer.key.raw, &hash, signature)? {
                return Ok((links, Some(ChainStatus::Broken)));
            }
            links.push(issuer.raw.to_vec());
            link = issuer;
        }
        let is_known = roots.contains(&link.raw);
        Ok((links, (!is_known).then_some(ChainStatus::Unknown)))
    }
}

impl Platform for Book {
    fn verifies(
        &self,
        scheme: Scheme,
        key: &[u8],
        message: Message<'_>,
        signature: &[u8],
    ) -> Result<bool, Unavailable> {
        self.schemes.borrow_mut().push((scheme, signature.len()));
        let Scheme::RsaPkcs1(digest) = scheme else {
            return Err(Unavailable::Failed("the book only has RSA".to_owned()));
        };
        let hash = match message {
            Message::Whole(message) => digest.compute_short(message),
            Message::Digest(hash) => hash.to_vec(),
        };
        self.is_signed(digest, key, &hash, signature)
            .map_err(|Malformed| Unavailable::Failed("not an RSA key".to_owned()))
    }

    fn chain(&self, request: ChainRequest<'_>) -> Result<Chain, Unavailable> {
        let question = (request.usage.to_owned(), request.at);
        let signer = self.has_signer.then(|| request.certificate.to_vec());
        let system = [&self.root[..]];
        let (roots, told, asked) = match request.roots {
            Roots::System => (&system[..], self.system, &self.asked),
            Roots::Only(roots) => (roots, self.ours, &self.asked_ours),
        };
        asked.borrow_mut().push(question);
        if let Some((status, last)) = told {
            return Ok(Chain {
                status: status(request.usage),
                certificates: signer.into_iter().chain([last.to_vec()]).collect(),
            });
        }
        let (links, defect) = self
            .links(request.certificate, request.others, roots)
            .map_err(|Malformed| Unavailable::Failed("not a certificate".to_owned()))?;
        Ok(Chain {
            status: defect.unwrap_or_else(|| (self.status)(request.usage)),
            certificates: signer.into_iter().chain(links).collect(),
        })
    }
}

/// RSASSA-PKCS1-v1_5 (RFC 8017 §8.2.2), a partir do resumo da mensagem.
pub fn verifies(digest: Digest, key: &[u8], hash: &[u8], signature: &[u8]) -> Result<bool, Malformed> {
    let mut info = Reader::new(key).read(SEQUENCE)?.inside();
    info.read(SEQUENCE)?;
    let key = info.read(BIT_STRING)?.content.strip_prefix(&[0]).ok_or(Malformed)?;
    let mut numbers = Reader::new(key).read(SEQUENCE)?.inside();
    let (modulus, exponent) = (numbers.read(INTEGER)?.content, numbers.read(INTEGER)?.content);

    let (method, length) = match digest {
        Digest::Sha256 => (1, 32),
        Digest::Sha384 => (2, 48),
        Digest::Sha512 => (3, 64),
    };
    let info = [
        &[0x30, 17 + length, 0x30, 0x0D, 0x06, 0x09][..],
        &[0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, method, 0x05, 0x00],
        &[0x04, length],
        hash,
    ]
    .concat();
    let padding = vec![0xFF; signature.len() - info.len() - 3];
    let expected = [&[0, 1][..], &padding, &[0], &info].concat();

    let modulus = Modulus::new(modulus);
    let [base, one, expected] = [signature, &[1], &expected].map(|bytes| modulus.digits_of(bytes));
    // Cada produto traz um fator a mais, que depende só de quantos se fizeram. Em vez de o tirar,
    // elevam-se a base e o um pelo mesmo caminho, e o fator sai igual dos dois lados.
    let [power, unit] = [base, one.clone()].map(|base| {
        let bits = exponent
            .iter()
            .flat_map(|byte| (0..8).rev().map(move |bit| byte >> bit & 1));
        let mut bits = bits.skip_while(|&bit| bit == 0);
        bits.next();
        bits.fold(base.clone(), |power, bit| {
            let square = modulus.times(&power, &power);
            if bit == 1 {
                modulus.times(&square, &base)
            } else {
                square
            }
        })
    });
    Ok(modulus.times(&power, &one) == modulus.times(&expected, &unit))
}

/// A conta com o resto da divisão por um número ímpar, pelo método de Montgomery. Os algarismos
/// têm 32 bits e vão do menor para o maior.
struct Modulus {
    digits: Vec<u32>,
    /// O que, vezes o primeiro algarismo, dá 1 negativo.
    inverse: u32,
}

impl Modulus {
    fn new(bytes: &[u8]) -> Self {
        let digits = digits_of(bytes);
        let first = digits.first().copied().unwrap_or(1);
        let inverse = (0..5).fold(1_u32, |inverse, _| {
            inverse.wrapping_mul(2_u32.wrapping_sub(first.wrapping_mul(inverse)))
        });
        Self {
            digits,
            inverse: inverse.wrapping_neg(),
        }
    }

    fn digits_of(&self, bytes: &[u8]) -> Vec<u32> {
        let mut digits = digits_of(bytes);
        digits.resize(self.digits.len(), 0);
        digits
    }

    /// `left × right`, dividido por 2³² tantas vezes quantos são os algarismos.
    fn times(&self, left: &[u32], right: &[u32]) -> Vec<u32> {
        let length = self.digits.len();
        let mut total = vec![0_u32; length + 2];
        for &digit in right {
            let carry = add_product(&mut total, left, digit);
            let (sum, overflow) = total[length].overflowing_add(carry);
            total[length] = sum;
            total[length + 1] = u32::from(overflow);

            let digit = total[0].wrapping_mul(self.inverse);
            let carry = add_product(&mut total, &self.digits, digit);
            let (sum, overflow) = total[length].overflowing_add(carry);
            total[length] = sum;
            total[length + 1] += u32::from(overflow);
            total.rotate_left(1);
            total[length + 1] = 0;
        }
        let is_larger = total[length] != 0 || total[..length].iter().rev().ge(self.digits.iter().rev());
        total.truncate(length);
        if is_larger {
            let mut borrow = false;
            for (digit, &modulus) in total.iter_mut().zip(&self.digits) {
                let (difference, first) = digit.overflowing_sub(modulus);
                let (difference, second) = difference.overflowing_sub(u32::from(borrow));
                *digit = difference;
                borrow = first || second;
            }
        }
        total
    }
}

fn digits_of(bytes: &[u8]) -> Vec<u32> {
    let zeros = bytes.iter().take_while(|&&byte| byte == 0).count();
    let digit_of = |chunk: &[u8]| chunk.iter().fold(0, |digit, &byte| digit << 8 | u32::from(byte));
    bytes[zeros..].rchunks(4).map(digit_of).collect()
}

/// Soma `number × digit` a `total` e devolve o que passou do tamanho de `number`.
fn add_product(total: &mut [u32], number: &[u32], digit: u32) -> u32 {
    let mut carry = 0;
    for (total, &other) in total.iter_mut().zip(number) {
        let sum = u64::from(other) * u64::from(digit) + u64::from(*total) + u64::from(carry);
        *total = u32::try_from(sum & u64::from(u32::MAX)).unwrap_or(0);
        carry = u32::try_from(sum >> 32).unwrap_or(0);
    }
    carry
}
