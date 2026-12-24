//! As raízes que o app traz: quais são, e quando valem.

use std::fmt::Write as _;

use pdf_attachments::signatures;

use super::book::{Answers, Book, verifies};
use super::{NOW, TestResult, check_one, clock, sample, summary};
use crate::algorithm::{Digest, Key};
use crate::anchors::{Authority, HELPERS, ROOTS, authority_of};
use crate::certificate::Certificate;
use crate::der::{BIT_STRING, Malformed, Reader, SEQUENCE};
use crate::platform::ChainStatus;
use crate::{Clock, Content, DeclaredDate, Moment, Period, Trust, Verdict, check_with};

const EMAIL: &str = "1.3.6.1.5.5.7.3.4";
const CLIENT: &str = "1.3.6.1.5.5.7.3.2";

/// As impressões digitais (SHA-256), conferidas em 24/12/2026. Em cada uma, a publicação oficial
/// por HTTPS e uma segunda fonte, de outro autor.
const FINGERPRINTS: [(&str, Authority, &str); 3] = [
    // O relatório WebTrust de 2025 da AC Raiz, em www.gov.br/iti (Comitê Gestor, Extratos de
    // Auditoria); a lista de raízes da Microsoft, no CCADB.
    (
        "Autoridade Certificadora Raiz Brasileira v5",
        Authority::IcpBrasil,
        "caa53fc6091c6951887c976e378f6ef89aa6377c55d97b6475422b71ed7e9b17",
    ),
    // O mesmo relatório; o pacote `org.demoiselle.signer:chain-icp-brasil:4.6.4`, no Maven
    // Central.
    (
        "Autoridade Certificadora Raiz Brasileira v12",
        Authority::IcpBrasil,
        "d8478e37ce19c690cf657381e68fe600e4e1a042536830f06847e03e554c4b01",
    ),
    // O arquivo que a página do Governo Digital manda importar no Adobe Reader
    // (www.gov.br/governodigital, "Importar certificados gov.br"); o pacote
    // `org.demoiselle.signer:chain-iti:4.6.4`, no Maven Central.
    (
        "Autoridade Certificadora Raiz do Governo Federal do Brasil v1",
        Authority::GovBr,
        "163bd003bc0df2beab88174b6d5b450b6e1dc973a64b2dc2a33218544f49ef4e",
    ),
];

/// Os emissores do gov.br, das mesmas duas fontes que a raiz dele.
const HELPER_FINGERPRINTS: [(&str, &str); 2] = [
    (
        "AC Intermediaria do Governo Federal do Brasil v1",
        "c96f8b6de022119717dfd2aeb6334e98036aaeb5c3818b4d84be1d267926d2e7",
    ),
    (
        "AC Final do Governo Federal do Brasil v1",
        "96bb5c41859fc51d88f305517be641d9ef4a5d601b1bb2352e7161e97ff8b852",
    ),
];

fn fingerprint(certificate: &[u8]) -> Result<String, std::fmt::Error> {
    let mut digits = String::new();
    for byte in Digest::Sha256.compute_short(certificate) {
        write!(digits, "{byte:02x}")?;
    }
    Ok(digits)
}

/// Se `issuer` assinou `certificate`, com RSA e SHA-512.
fn is_issued_by(certificate: &Certificate<'_>, issuer: &Certificate<'_>) -> Result<bool, Malformed> {
    let mut parts = Reader::new(certificate.raw).read(SEQUENCE)?.inside();
    let hash = Digest::Sha512.compute_short(parts.read(SEQUENCE)?.raw);
    parts.read(SEQUENCE)?;
    let signature = parts.read(BIT_STRING)?.content.get(1..).ok_or(Malformed)?;
    Ok(certificate.issuer.raw == issuer.subject.raw && verifies(Digest::Sha512, issuer.key.raw, &hash, signature)?)
}

#[test]
fn the_roots_are_the_published_ones() -> TestResult {
    assert_eq!(ROOTS.len(), FINGERPRINTS.len());
    for (root, (name, authority, expected)) in ROOTS.into_iter().zip(FINGERPRINTS) {
        assert_eq!(fingerprint(root)?, expected, "{name}");
        assert_eq!(authority_of(root), Some(authority), "{name}");
        let root = Certificate::read(root).map_err(|_| name)?;
        assert_eq!(root.subject_name().as_deref(), Some(name));
        assert!(root.is_self_issued(), "{name}");
        assert!(
            is_issued_by(&root, &root).map_err(|_| name)?,
            "{name}: a assinatura dela"
        );
        assert!(root.covers(NOW), "{name}: está no prazo");
        assert!(!root.signed_with.is_broken(), "{name}: método forte");
        assert_eq!(root.key(), Ok(Key::Rsa { bits: 4096 }), "{name}: chave que se confere");
        assert!(root.signing_usages().is_empty(), "{name}: não é de pessoa");
    }
    Ok(())
}

/// O que ajuda a montar a cadeia do gov.br chega à raiz dele, e não vale como raiz.
#[test]
fn the_helpers_lead_to_the_root_and_are_not_one() -> TestResult {
    let mut issuer = Certificate::read(ROOTS[2]).map_err(|_| "a raiz do gov.br")?;
    assert_eq!(HELPERS.len(), HELPER_FINGERPRINTS.len());
    for (helper, (name, expected)) in HELPERS.into_iter().zip(HELPER_FINGERPRINTS) {
        assert_eq!(fingerprint(helper)?, expected, "{name}");
        assert_eq!(authority_of(helper), None, "{name}");
        let helper = Certificate::read(helper).map_err(|_| name)?;
        assert_eq!(helper.subject_name().as_deref(), Some(name));
        assert!(!helper.is_self_issued(), "{name}");
        assert!(helper.covers(NOW), "{name}: está no prazo");
        assert!(is_issued_by(&helper, &issuer).map_err(|_| name)?, "{name}: o emissor");
        issuer = helper;
    }
    Ok(())
}

/// O sistema de mentira que não conhece o emissor, e responde `status` pelas raízes do app.
fn unaware(status: Answers, last: &'static [u8]) -> Result<Book, Box<dyn std::error::Error>> {
    let mut book = Book::new(|_| ChainStatus::Unknown)?;
    book.ours = Some((status, last));
    Ok(book)
}

#[test]
fn the_issuer_unknown_to_windows_may_be_one_of_ours() -> TestResult {
    for (root, (name, authority, _)) in ROOTS.into_iter().zip(FINGERPRINTS) {
        let book = unaware(|_| ChainStatus::Trusted, root)?;
        let check = check_one(&sample("pkcs7-rsa.pdf")?, &book)?;
        let recognized = Some(("Ana Lima", Trust::Recognized));
        assert_eq!(summary(&check), (Verdict::Valid, Content::Intact, recognized), "{name}");
        let certificate = check.certificate.ok_or("o certificado")?;
        assert_eq!(certificate.authority, Some(authority), "{name}");
        assert_eq!(*book.asked_ours.borrow(), [(EMAIL.to_owned(), NOW)], "{name}");
    }
    Ok(())
}

/// O Windows conhece uma parte delas: quem confia é ele, e a cadeia se diz do mesmo jeito.
#[test]
fn the_chain_has_the_same_name_when_windows_knows_the_root() -> TestResult {
    for (root, (name, authority, _)) in ROOTS.into_iter().zip(FINGERPRINTS) {
        let mut book = Book::new(|_| ChainStatus::Unknown)?;
        book.system = Some((|_| ChainStatus::Trusted, root));
        let check = check_one(&sample("pkcs7-rsa.pdf")?, &book)?;
        let certificate = check.certificate.ok_or("o certificado")?;
        assert_eq!(
            (certificate.trust, certificate.authority),
            (Trust::Trusted, Some(authority)),
            "{name}"
        );
        assert!(book.asked_ours.borrow().is_empty(), "{name}");
    }
    Ok(())
}

/// O prazo vale para o que as raízes do app reconhecem como para o resto.
#[test]
fn a_recognized_certificate_out_of_its_period_is_not_valid() -> TestResult {
    let book = unaware(|_| ChainStatus::Trusted, ROOTS[0])?;
    for name in ["expired.pdf", "dated-before.pdf"] {
        let check = check_one(&sample(name)?, &book)?;
        assert_eq!(check.verdict, Verdict::OutOfDate, "{name}");
        let certificate = check.certificate.ok_or("o certificado")?;
        assert_eq!(certificate.trust, Trust::Recognized, "{name}");
    }
    Ok(())
}

/// O que o Windows recusa continua recusado, em qualquer dos usos, e às raízes do app nem se
/// pergunta.
#[test]
fn our_roots_never_undo_what_windows_says() -> TestResult {
    let answers: [(Answers, Trust); 7] = [
        (|_| ChainStatus::Trusted, Trust::Trusted),
        (|_| ChainStatus::Blocked, Trust::Blocked),
        (|_| ChainStatus::WrongUsage, Trust::NotForSigning),
        (|_| ChainStatus::Expired, Trust::Rejected),
        (|_| ChainStatus::Broken, Trust::Rejected),
        (
            |usage| {
                if usage == EMAIL {
                    ChainStatus::Unknown
                } else {
                    ChainStatus::Broken
                }
            },
            Trust::Rejected,
        ),
        (
            |usage| {
                if usage == EMAIL {
                    ChainStatus::Unknown
                } else {
                    ChainStatus::Blocked
                }
            },
            Trust::Blocked,
        ),
    ];
    for (at, (answer, trust)) in answers.into_iter().enumerate() {
        let mut book = Book::new(answer)?;
        book.ours = Some((|_| ChainStatus::Trusted, ROOTS[0]));
        let check = check_one(&sample("pkcs7-rsa.pdf")?, &book)?;
        let certificate = check.certificate.ok_or("o certificado")?;
        assert_eq!((certificate.trust, certificate.authority), (trust, None), "caso {at}");
        assert!(book.asked_ours.borrow().is_empty(), "caso {at}");
    }

    // O uso que o Windows negou não se pergunta de novo.
    let mut book = Book::new(|usage| {
        if usage == EMAIL {
            ChainStatus::WrongUsage
        } else {
            ChainStatus::Unknown
        }
    })?;
    book.ours = Some((|_| ChainStatus::WrongUsage, ROOTS[0]));
    let check = check_one(&sample("pkcs7-rsa.pdf")?, &book)?;
    let refused = Some(("Ana Lima", Trust::NotForSigning));
    assert_eq!(summary(&check), (Verdict::UnconfirmedSigner, Content::Intact, refused));
    assert_eq!(*book.asked_ours.borrow(), [(CLIENT.to_owned(), NOW)]);

    // Nem do que se assinou a si mesmo, ou não serve para assinar.
    for name in ["self-signed.pdf", "not-for-signing.pdf", "site.pdf"] {
        let book = unaware(|_| ChainStatus::Trusted, ROOTS[0])?;
        let check = check_one(&sample(name)?, &book)?;
        assert_eq!(check.verdict, Verdict::UnconfirmedSigner, "{name}");
        assert!(book.asked_ours.borrow().is_empty(), "{name}");
    }
    Ok(())
}

#[test]
fn a_chain_to_our_roots_passes_the_same_sieve() -> TestResult {
    let answers: [(Answers, Trust); 5] = [
        (|_| ChainStatus::Unknown, Trust::UnknownIssuer),
        (|_| ChainStatus::Blocked, Trust::Blocked),
        (|_| ChainStatus::WrongUsage, Trust::NotForSigning),
        (|_| ChainStatus::Expired, Trust::Rejected),
        (|_| ChainStatus::Broken, Trust::Rejected),
    ];
    for (answer, trust) in answers {
        let check = check_one(&sample("pkcs7-rsa.pdf")?, &unaware(answer, ROOTS[0])?)?;
        let expected = (Verdict::UnconfirmedSigner, Content::Intact, Some(("Ana Lima", trust)));
        assert_eq!(summary(&check), expected);
    }

    // Diz que confia, e a raiz não é uma das do app: nem a de teste, nem um emissor do gov.br.
    let test_root: &'static [u8] = include_bytes!("../../samples/root.cer");
    for last in [test_root, HELPERS[0], HELPERS[1]] {
        let check = check_one(&sample("pkcs7-rsa.pdf")?, &unaware(|_| ChainStatus::Trusted, last)?)?;
        let unchecked = Some(("Ana Lima", Trust::Unchecked));
        assert_eq!(
            summary(&check),
            (Verdict::UnconfirmedSigner, Content::Intact, unchecked)
        );
    }

    let mut book = unaware(|_| ChainStatus::Trusted, ROOTS[0])?;
    book.has_signer = false;
    let check = check_one(&sample("pkcs7-rsa.pdf")?, &book)?;
    let certificate = check.certificate.ok_or("o certificado")?;
    assert_eq!(certificate.trust, Trust::Unchecked, "a cadeia é de outro certificado");
    Ok(())
}

/// A cadeia do emissor de teste, seguida elo por elo até as raízes do app, não chega a nenhuma.
#[test]
fn a_foreign_chain_does_not_reach_our_roots() -> TestResult {
    let book = Book::new(|_| ChainStatus::Unknown)?;
    let check = check_one(&sample("pkcs7-rsa.pdf")?, &book)?;
    let unknown = Some(("Ana Lima", Trust::UnknownIssuer));
    assert_eq!(summary(&check), (Verdict::UnconfirmedSigner, Content::Intact, unknown));
    assert_eq!(book.asked_ours.borrow().len(), 2, "um por uso");
    Ok(())
}

/// A raiz que já venceu não volta por causa da data que o arquivo declara.
#[test]
fn an_expired_root_confirms_nobody() -> TestResult {
    let bytes = sample("pkcs7-rsa.pdf")?;
    let signatures = signatures::read(&bytes, None)?;
    let end = Certificate::read(ROOTS[0]).map_err(|_| "a raiz")?.not_after;
    for (now, verdict, trust) in [
        (end, Verdict::Valid, Trust::Recognized),
        (Moment(end.0 + 1), Verdict::UnconfirmedSigner, Trust::Rejected),
    ] {
        let book = unaware(|_| ChainStatus::Trusted, ROOTS[0])?;
        let clock = Clock { now, ..clock() };
        let checks = check_with(&bytes, &signatures.found, &book, clock);
        let check = checks.first().ok_or("a assinatura")?;
        let certificate = check.certificate.as_ref().ok_or("o certificado")?;
        assert_eq!(certificate.period, Period::Current, "{now}");
        assert_eq!(certificate.declared_date, Some(DeclaredDate::InPeriod), "{now}");
        assert_eq!((check.verdict, certificate.trust), (verdict, trust), "{now}");
    }
    Ok(())
}
