//! A assinatura sem atributos assinados: quando vale, e que ela e a que os traz nunca se
//! confundem.

use std::error::Error;

use pdf_attachments::signatures::{self, Profile};

use super::book::Book;
use super::hostile::{SIGNED_DATA, element, message, signed_data};
use super::{TestResult, check_one, clock, replace, sample, summary, value, value_range, with_value};
use crate::algorithm::{Digest, Scheme};
use crate::cms::{self, Covered};
use crate::der::{Malformed, Reader, SEQUENCE, SET, context};
use crate::platform::{Message, Platform};
use crate::{Content, Reason, Trust, Verdict, check_with, compare};

const MISMATCHED: (Verdict, Content, Option<(&str, Trust)>) = (Verdict::Mismatched, Content::Mismatched, None);
const MALFORMED: (Verdict, Content, Option<(&str, Trust)>) =
    (Verdict::Unchecked, Content::Unchecked(Reason::Malformed), None);

/// O lugar dos atributos entre os campos do signatário, depois da versão, do certificado e do
/// resumo (RFC 5652 §5.3).
const ATTRIBUTES: usize = 3;

/// Cada elemento de `bytes`, inteiro.
fn elements(bytes: &[u8]) -> Result<Vec<Vec<u8>>, Box<dyn Error>> {
    let mut reader = Reader::new(bytes);
    let mut found = Vec::new();
    while !reader.is_empty() {
        let element = reader.any().map_err(|Malformed| "um elemento")?;
        found.push(element.raw.to_vec());
    }
    Ok(found)
}

/// A mensagem `value` com os campos do signatário mudados por `change`.
fn with_signer(value: &[u8], change: impl FnOnce(&mut Vec<Vec<u8>>)) -> Result<Vec<u8>, Box<dyn Error>> {
    let mut fields = elements(&signed_data(value))?;
    let signers = fields.pop().ok_or("os signatários")?;
    let signer = Reader::new(&signers)
        .read(SET)
        .and_then(|set| set.inside().read(SEQUENCE))
        .map_err(|Malformed| "o signatário")?;
    let mut parts = elements(signer.content)?;
    change(&mut parts);
    fields.push(element(SET, &element(SEQUENCE, &parts.concat())));
    Ok(message(&fields.concat()))
}

/// Os atributos que diriam a verdade sobre `content`: o tipo dele e o resumo.
fn attributes_of(content: &[&[u8]]) -> Vec<u8> {
    const NAME: [u8; 10] = [0x06, 0x09, 0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x09];
    let attribute = |id: u8, value: &[u8]| {
        let name = [&NAME[..], &[id]].concat();
        element(SEQUENCE, &[name, element(SET, value)].concat())
    };
    let data = [0x06, 0x09, 0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x07, 0x01];
    let digest = Digest::Sha256.compute_short(&content.concat());
    element(
        context(0),
        &[attribute(3, &data), attribute(4, &element(0x04, &digest))].concat(),
    )
}

/// Os dois trechos de `bytes` em volta do valor da assinatura.
fn content_of(bytes: &[u8]) -> Result<[&[u8]; 2], Box<dyn Error>> {
    let hole = value_range(bytes)?;
    Ok([&bytes[..hole.start - 1], &bytes[hole.end + 1..]])
}

/// A conta é uma só: o conteúdo mexido e a assinatura de outra chave dão a mesma resposta, e de
/// nenhum dos dois se diz o nome.
#[test]
fn a_change_anywhere_is_an_invalid_signature_of_nobody() -> TestResult {
    let whole = sample("no-attributes.pdf")?;
    for (from, to) in [
        ("favoravel", "contrario"),
        ("Nome Declarado", "Nome Declarada"),
        ("D:20260302", "D:20260303"),
        ("%PDF-1.7", "%PDF-1.6"),
    ] {
        let changed = replace(&whole, from.as_bytes(), to.as_bytes())?;
        assert_eq!(summary(&check_one(&changed, &Book::trusting()?)?), MISMATCHED, "{from}");
    }
    let mut value = value(&whole)?;
    let last = value.len() - 1;
    value[last] ^= 1;
    let changed = with_value(&whole, &value)?;
    assert_eq!(summary(&check_one(&changed, &Book::trusting()?)?), MISMATCHED);
    Ok(())
}

/// O perfil europeu exige os atributos, e o conteúdo de outro tipo também (RFC 5652 §5.3).
#[test]
fn the_attributes_may_be_missing_only_from_a_plain_pkcs7() -> TestResult {
    let whole = sample("no-attributes.pdf")?;
    let original = value(&whole)?;
    assert!(cms::read(&original, Profile::Pkcs7).is_ok());
    assert_eq!(cms::read(&original, Profile::Cades).err(), Some(Reason::Malformed));

    let mut fields = elements(&signed_data(&original))?;
    fields[2] = element(SEQUENCE, &SIGNED_DATA);
    let changed = with_value(&whole, &message(&fields.concat()))?;
    assert_eq!(summary(&check_one(&changed, &Book::trusting()?)?), MALFORMED);
    Ok(())
}

/// Pôr atributos, mesmo os certos, numa assinatura feita sem eles não a faz valer.
#[test]
fn a_signature_made_without_attributes_does_not_serve_with_them() -> TestResult {
    let whole = sample("no-attributes.pdf")?;
    let original = value(&whole)?;
    assert_eq!(
        with_signer(&original, |_| ())?,
        original,
        "o teste sabe remontar a mensagem"
    );
    let attributes = attributes_of(&content_of(&whole)?);
    let changed = with_signer(&original, |parts| parts.insert(ATTRIBUTES, attributes))?;
    let changed = with_value(&whole, &changed)?;
    assert_eq!(summary(&check_one(&changed, &Book::trusting()?)?), MISMATCHED);

    // A lista vazia não é o mesmo que nenhuma lista.
    let empty = with_signer(&original, |parts| {
        parts.insert(ATTRIBUTES, element(context(0), &[]));
    })?;
    let changed = with_value(&whole, &empty)?;
    assert_eq!(summary(&check_one(&changed, &Book::trusting()?)?), MALFORMED);
    Ok(())
}

/// Tirar os atributos de uma assinatura feita com eles também não, nem para os bytes que ela de
/// fato assinou.
#[test]
fn a_signature_made_with_attributes_does_not_serve_without_them() -> TestResult {
    let whole = sample("pkcs7-rsa.pdf")?;
    let original = value(&whole)?;
    let stripped = with_signer(&original, |parts| {
        parts.remove(ATTRIBUTES);
    })?;
    let changed = with_value(&whole, &stripped)?;
    assert_eq!(summary(&check_one(&changed, &Book::trusting()?)?), MISMATCHED);

    let with = cms::read(&original, Profile::Pkcs7).map_err(|reason| format!("{reason:?}"))?;
    let without = cms::read(&stripped, Profile::Pkcs7).map_err(|reason| format!("{reason:?}"))?;
    let Covered::Attributes { message, .. } = &with.covered else {
        return Err("os atributos".into());
    };
    let book = Book::trusting()?;
    let scheme = Scheme::RsaPkcs1(Digest::Sha256);
    let is_signed = book.verifies(scheme, with.signer.key.raw, Message::Whole(message), without.signature)?;
    assert!(is_signed, "é o que ela assinou");
    let answer = compare(&[message, b""], &without, &book, clock().deadline);
    assert_eq!(answer, Err(Reason::Malformed), "e não é um PDF");
    Ok(())
}

/// O conteúdo tem de começar por `%PDF-`, no primeiro byte.
#[test]
fn without_attributes_the_content_must_start_as_a_pdf() -> TestResult {
    let whole = sample("no-attributes.pdf")?;
    let value = value(&whole)?;
    let signed = cms::read(&value, Profile::Pkcs7).map_err(|reason| format!("{reason:?}"))?;
    let book = Book::trusting()?;
    let answer = |content: &[&[u8]]| compare(content, &signed, &book, clock().deadline);
    let [before, after] = content_of(&whole)?;
    assert_eq!(answer(&[before, after]), Ok(Content::Intact));
    assert_eq!(answer(&[b"%PDF-", after]), Ok(Content::Mismatched));
    for start in ["", "%PDF", "%pdf-1.7", "\n%PDF-1.7", "1%PDF-1.7"] {
        assert_eq!(answer(&[start.as_bytes(), after]), Err(Reason::Malformed), "{start:?}");
    }
    assert_eq!(answer(&[]), Err(Reason::Malformed));

    // Com os atributos, o que se assina são eles, e o começo do arquivo não muda a resposta.
    let changed = replace(&sample("pkcs7-rsa.pdf")?, b"%PDF-1.7", b"%PDF 1.7")?;
    let signatures = signatures::read(&sample("pkcs7-rsa.pdf")?, None)?;
    let checks = check_with(&changed, &signatures.found, &book, clock());
    assert_eq!(checks[0].content, Content::Altered);
    Ok(())
}

/// Não há outra data além da que o dicionário da assinatura declara.
#[test]
fn without_a_declared_date_none_is_told() -> TestResult {
    let whole = sample("no-attributes.pdf")?;
    let mut signatures = signatures::read(&whole, None)?;
    signatures.found[0].signed_at = None;
    let checks = check_with(&whole, &signatures.found, &Book::trusting()?, clock());
    assert_eq!(checks[0].verdict, Verdict::Valid);
    let certificate = checks[0].certificate.as_ref().ok_or("o certificado")?;
    assert_eq!(certificate.declared_date, None);
    Ok(())
}
