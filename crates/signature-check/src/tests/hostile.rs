//! O valor da assinatura mexido: nada do que se mude nele, ou no arquivo, pode dar "válida".

use super::book::Book;
use super::{TestResult, check_one, checks, find, sample, summary, value, value_range, with_value};
use crate::{Content, Reason, Trust, Verdict};

const ANA: Option<(&str, Trust)> = Some(("Ana Lima", Trust::Trusted));

/// De quantos em quantos bytes se mexe no arquivo. É primo, para cair em todo tipo de lugar.
const STEP: usize = 23;

/// Um elemento ASN.1 com o conteúdo de até 65 535 bytes.
pub fn element(tag: u8, content: &[u8]) -> Vec<u8> {
    let length = u16::try_from(content.len()).unwrap_or(u16::MAX).to_be_bytes();
    let header = match length {
        [0, short] if short < 0x80 => vec![tag, short],
        [0, long] => vec![tag, 0x81, long],
        [high, low] => vec![tag, 0x82, high, low],
    };
    [&header, content].concat()
}

/// O que há dentro do `SignedData` de um CMS.
pub fn signed_data(value: &[u8]) -> Vec<u8> {
    // Três embrulhos de quatro bytes de cabeçalho, e o identificador de onze.
    value[4 + 11 + 4 + 4..].to_vec()
}

pub const SIGNED_DATA: [u8; 11] = [0x06, 0x09, 0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x07, 0x02];

pub fn message(signed_data: &[u8]) -> Vec<u8> {
    let inner = element(0xA0, &element(0x30, signed_data));
    element(0x30, &[&SIGNED_DATA[..], &inner].concat())
}

#[test]
fn the_signature_must_match_the_certificate_that_comes_with_it() -> TestResult {
    let whole = sample("pkcs7-rsa.pdf")?;
    let mut value = value(&whole)?;
    // O fim da mensagem é a assinatura.
    let last = value.len() - 1;
    value[last] ^= 1;
    let check = check_one(&with_value(&whole, &value)?, &Book::trusting()?)?;
    let expected = (Verdict::Mismatched, Content::Mismatched, None);
    assert_eq!(summary(&check), expected, "o nome do certificado não aparece");
    Ok(())
}

#[test]
fn a_good_signature_of_another_document_does_not_serve() -> TestResult {
    let whole = sample("pkcs7-rsa.pdf")?;
    let other = value(&sample("dated-before.pdf")?)?;
    let check = check_one(&with_value(&whole, &other)?, &Book::trusting()?)?;
    assert_eq!(summary(&check), (Verdict::Altered, Content::Altered, ANA));
    Ok(())
}

#[test]
fn only_zeros_may_come_after_the_message() -> TestResult {
    let whole = sample("pkcs7-rsa.pdf")?;
    let value = value(&whole)?;
    assert_eq!(message(&signed_data(&value)), value, "o teste sabe remontar a mensagem");
    for (case, leftover) in [("logo depois", 0), ("no fim", 3_000)] {
        let changed = [&value[..], &vec![0; leftover], &[1]].concat();
        let check = check_one(&with_value(&whole, &changed)?, &Book::trusting()?)?;
        let expected = (Verdict::Unchecked, Content::Unchecked(Reason::Malformed), None);
        assert_eq!(summary(&check), expected, "{case}");
    }
    Ok(())
}

/// A forma que as bibliotecas Java gravam: os embrulhos de fora sem o tamanho.
#[test]
fn the_wrapping_may_have_an_indefinite_length() -> TestResult {
    let whole = sample("pkcs7-rsa.pdf")?;
    let inside = signed_data(&value(&whole)?);
    let indefinite = [
        &[0x30, 0x80][..],
        &SIGNED_DATA,
        &[0xA0, 0x80, 0x30, 0x80],
        &inside,
        &[0; 6],
    ]
    .concat();
    let check = check_one(&with_value(&whole, &indefinite)?, &Book::trusting()?)?;
    assert_eq!(summary(&check), (Verdict::Valid, Content::Intact, ANA));
    Ok(())
}

/// O certificado é achado pelo que o signatário diz dele. Dois com a mesma identidade, ou o de
/// outra pessoa, não respondem por ninguém.
#[test]
fn the_certificate_is_the_one_the_signer_names() -> TestResult {
    let whole = sample("pkcs7-rsa.pdf")?;
    // "Ana Lima", em hexadecimal; o último algarismo troca o "a" por um "b".
    let name = b"0C08416E61204C696D61";
    let twice = {
        let mut inside = signed_data(&value(&whole)?);
        let start = find(&inside, &[0xA0, 0x82])?;
        let length = usize::from(inside[start + 2]) * 256 + usize::from(inside[start + 3]);
        let list = inside[start + 4..start + 4 + length].to_vec();
        // A mesma lista outra vez, com um certificado a menos na conta: o de um nome trocado.
        let mut copy = list.clone();
        let at = find(&copy, b"Ana Lima")?;
        copy[at + 7] = b'o';
        inside.splice(start..start + 4 + length, element(0xA0, &[list, copy].concat()));
        with_value(&whole, &message(&inside))?
    };
    let renamed = {
        let range = value_range(&whole)?;
        let at = range.start + find(&whole[range], name)?;
        let mut changed = whole;
        changed[at + name.len() - 1] = b'2';
        changed
    };
    let check = check_one(&twice, &Book::trusting()?)?;
    let expected = (Verdict::Unchecked, Content::Unchecked(Reason::Malformed), None);
    assert_eq!(summary(&check), expected, "dois certificados com a mesma identidade");

    // A assinatura ainda bate com a chave, mas o emissor não assinou aquele nome.
    let check = check_one(&renamed, &Book::trusting()?)?;
    let certificate = Some(("Ana Limb", Trust::Rejected));
    let expected = (Verdict::UnconfirmedSigner, Content::Intact, certificate);
    assert_eq!(summary(&check), expected);
    Ok(())
}

/// Um byte do arquivo por vez, dos muitos que há. O valor da assinatura está em hexadecimal, então os dele
/// se trocam por outro algarismo.
///
/// Do que há na mensagem, nem tudo é assinado: os números de versão, a lista dos resumos usados,
/// um certificado a mais. Mexer aí não muda nada do que se diz.
///
/// Com o passo de 1, que os confere todos, leva um minuto.
#[test]
fn no_single_change_makes_the_answer_a_different_valid_one() -> TestResult {
    let book = Book::trusting()?;
    for name in ["pkcs7-rsa.pdf", "cades-rsa.pdf", "no-attributes.pdf"] {
        let whole = sample(name)?;
        let hole = value_range(&whole)?;
        let used = hole.start + value(&whole)?.len() * 2;
        let original = check_one(&whole, &book)?;
        assert_eq!(original.verdict, Verdict::Valid);
        for at in (0..used).chain(hole.end..whole.len()).step_by(STEP) {
            let mut changed = whole.clone();
            changed[at] = match whole[at] {
                b'0' => b'1',
                b'1'..=b'9' | b'A'..=b'F' => b'0',
                other => other ^ 1,
            };
            let checks = checks(&changed, &book).unwrap_or_default();
            for check in checks.iter().filter(|check| check.verdict == Verdict::Valid) {
                assert!(hole.contains(&at), "{name}: o byte {at} é assinado");
                assert_eq!(*check, original, "{name}: o byte {at}");
            }
        }
    }
    Ok(())
}
