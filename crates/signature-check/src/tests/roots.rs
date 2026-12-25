//! As raízes que o app traz: quais são, e quando valem.

use std::error::Error;
use std::fmt::Write as _;
use std::time::{Duration, Instant};

use pdf_attachments::signatures::Profile;

use super::book::{Answers, Book};
use super::{
    NOW, TEST_ANCHORS, TEST_ROOT, TestResult, check_one, check_one_by, checks_by, clock, find, replace, sample,
    summary, value, with_value,
};
use crate::algorithm::{Digest, Key, Scheme};
use crate::anchors::{Anchors, Authority, BRAZILIAN, HELPERS, ROOTS};
use crate::certificate::{Certificate, EMAIL_USAGE};
use crate::chain::to_anchors;
use crate::cms;
use crate::der::{BIT_STRING, Reader, SEQUENCE};
use crate::platform::{ChainRequest, ChainStatus, Message, Platform, Unavailable};
use crate::{Content, Level, Period, Trust, Verdict};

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

/// Se `issuer` assinou `certificate`, com RSA e SHA-512, pela conta de `platform`.
pub fn is_issued_by(
    certificate: &Certificate<'_>,
    issuer: &Certificate<'_>,
    platform: &impl Platform,
) -> Result<bool, Box<dyn Error>> {
    let mut parts = Reader::new(certificate.raw)
        .read(SEQUENCE)
        .map_err(|_| "o certificado")?
        .inside();
    let signed = parts.read(SEQUENCE).map_err(|_| "o que se assina")?;
    parts.read(SEQUENCE).map_err(|_| "o método")?;
    let signature = parts.read(BIT_STRING).map_err(|_| "a assinatura")?;
    let signature = signature.content.get(1..).ok_or("a assinatura")?;
    let scheme = Scheme::RsaPkcs1(Digest::Sha512);
    let holds = platform.verifies(scheme, issuer.key.raw, Message::Whole(signed.raw), signature)?;
    Ok(certificate.issuer.raw == issuer.subject.raw && holds)
}

#[test]
fn the_roots_are_the_published_ones() -> TestResult {
    assert_eq!(ROOTS.len(), FINGERPRINTS.len());
    for ((root, own_authority), (name, authority, expected)) in ROOTS.into_iter().zip(FINGERPRINTS) {
        assert_eq!(fingerprint(root)?, expected, "{name}");
        assert_eq!(own_authority, authority, "{name}");
        let root = Certificate::read(root).map_err(|_| name)?;
        assert_eq!(root.subject_name().as_deref(), Some(name));
        assert!(root.is_self_issued(), "{name}");
        let holds = is_issued_by(&root, &root, &Book::trusting()?)?;
        assert!(holds, "{name}: a assinatura dela");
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
    let mut issuer = Certificate::read(ROOTS[2].0).map_err(|_| "a raiz do gov.br")?;
    assert_eq!(HELPERS.len(), HELPER_FINGERPRINTS.len());
    for (helper, (name, expected)) in HELPERS.into_iter().zip(HELPER_FINGERPRINTS) {
        assert_eq!(fingerprint(helper)?, expected, "{name}");
        assert_eq!(BRAZILIAN.authority_of(helper), None, "{name}");
        let helper = Certificate::read(helper).map_err(|_| name)?;
        assert_eq!(helper.subject_name().as_deref(), Some(name));
        assert!(!helper.is_self_issued(), "{name}");
        assert!(helper.covers(NOW), "{name}: está no prazo");
        assert!(helper.may_issue(), "{name}");
        assert!(is_issued_by(&helper, &issuer, &Book::trusting()?)?, "{name}: o emissor");
        issuer = helper;
    }
    Ok(())
}

/// O sistema de mentira que não conhece emissor nenhum.
fn unaware() -> Result<Book, Box<dyn std::error::Error>> {
    Book::new(|_| ChainStatus::Unknown)
}

/// A cadeia se monta de verdade, elo por elo, até a raiz de teste.
#[test]
fn the_issuer_unknown_to_windows_may_be_one_of_ours() -> TestResult {
    for (name, holder, asked) in [
        ("pkcs7-rsa.pdf", "Ana Lima", [EMAIL, CLIENT].as_slice()),
        ("cades-rsa.pdf", "Ana Lima", &[EMAIL, CLIENT]),
        ("no-attributes.pdf", "Ana Lima", &[EMAIL, CLIENT]),
        ("client-only.pdf", "Elisa Prado", &[CLIENT]),
        // O limite do emissor é de endereços de e-mail, e o certificado não traz nenhum.
        ("issuer-with-limits.pdf", "Rui Lobo", &[EMAIL, CLIENT]),
    ] {
        let book = unaware()?;
        let check = check_one_by(&sample(name)?, &book, TEST_ANCHORS)?;
        let recognized = Some((holder, Trust::Recognized));
        assert_eq!(summary(&check), (Verdict::Valid, Content::Intact, recognized), "{name}");
        let certificate = check.certificate.ok_or("o certificado")?;
        assert_eq!(certificate.authority, Some(Authority::IcpBrasil), "{name}");
        // Ao Windows se pergunta antes, por todos os usos.
        let usages: Vec<_> = book.asked().into_iter().map(|(usage, _)| usage).collect();
        assert_eq!(usages, asked, "{name}");
    }
    Ok(())
}

/// O Windows conhece uma parte delas: quem confia é ele, e a cadeia se diz do mesmo jeito.
#[test]
fn the_chain_has_the_same_name_when_windows_knows_the_root() -> TestResult {
    for ((root, authority), (name, ..)) in ROOTS.into_iter().zip(FINGERPRINTS) {
        let mut book = unaware()?;
        book.told = Some((|_| ChainStatus::Trusted, root));
        let check = check_one(&sample("pkcs7-rsa.pdf")?, &book)?;
        let certificate = check.certificate.ok_or("o certificado")?;
        assert_eq!(
            (certificate.trust, certificate.authority),
            (Trust::Trusted, Some(authority)),
            "{name}"
        );
    }
    Ok(())
}

/// O prazo vale para o que as raízes do app reconhecem como para o resto.
#[test]
fn a_recognized_certificate_out_of_its_period_is_not_valid() -> TestResult {
    for name in ["expired.pdf", "dated-before.pdf"] {
        let check = check_one_by(&sample(name)?, &unaware()?, TEST_ANCHORS)?;
        assert_eq!(check.verdict, Verdict::OutOfDate, "{name}");
        let certificate = check.certificate.ok_or("o certificado")?;
        assert_eq!(certificate.trust, Trust::Recognized, "{name}");
    }
    Ok(())
}

/// O que o Windows recusa continua recusado, em qualquer dos usos, mesmo que as raízes do app o
/// reconhecessem.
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
        let check = check_one_by(&sample("pkcs7-rsa.pdf")?, &Book::new(answer)?, TEST_ANCHORS)?;
        let certificate = check.certificate.ok_or("o certificado")?;
        assert_eq!(certificate.trust, trust, "caso {at}");
    }

    // O uso que ele negou não impede o outro, de que ele não conhece o emissor.
    let book = Book::new(|usage| {
        if usage == EMAIL {
            ChainStatus::WrongUsage
        } else {
            ChainStatus::Unknown
        }
    })?;
    let check = check_one_by(&sample("pkcs7-rsa.pdf")?, &book, TEST_ANCHORS)?;
    assert_eq!(check.verdict, Verdict::Valid);
    Ok(())
}

/// Chegar à raiz não basta: cada elo tem de ter sido emitido por quem podia, para isto.
#[test]
fn only_a_sound_chain_reaches_our_roots() -> TestResult {
    for (name, holder, trust) in [
        ("no-issuer.pdf", "Ana Lima", Trust::UnknownIssuer),
        ("self-signed.pdf", "Ana Lima", Trust::SelfSigned),
        ("not-for-signing.pdf", "servidor.exemplo", Trust::NotForSigning),
        ("site.pdf", "www.exemplo", Trust::NotForSigning),
        ("site-any-usage.pdf", "www.exemplo", Trust::NotForSigning),
        ("email-out-of-limits.pdf", "Lia Matos", Trust::Rejected),
        ("issued-by-a-person.pdf", "Falso Emitido", Trust::Rejected),
        ("issued-without-power.pdf", "Ivo Sales", Trust::Rejected),
        // Um elo assinado com um método que já não prova nada.
        ("old-issuer.pdf", "Fábio Costa", Trust::Rejected),
    ] {
        let check = check_one_by(&sample(name)?, &unaware()?, TEST_ANCHORS)?;
        let expected = (Verdict::UnconfirmedSigner, Content::Intact, Some((holder, trust)));
        assert_eq!(summary(&check), expected, "{name}");
        let certificate = check.certificate.ok_or("o certificado")?;
        assert_eq!(certificate.authority, None, "{name}");
    }
    Ok(())
}

/// O que a pessoa ou a empresa mandou o Windows recusar não volta pelas raízes do app, esteja onde
/// estiver na cadeia. Sem saber se é o caso, não se confirma ninguém.
#[test]
fn what_windows_was_told_to_refuse_is_not_recognized() -> TestResult {
    let bytes = sample("pkcs7-rsa.pdf")?;
    let mut book = unaware()?;
    // Pergunta-se pela cadeia toda: quem assinou, o emissor e a raiz.
    book.refusal = |certificates| Ok(certificates.len() == 3 && certificates.contains(&TEST_ROOT.to_vec()));
    let check = check_one_by(&bytes, &book, TEST_ANCHORS)?;
    let blocked = Some(("Ana Lima", Trust::Blocked));
    assert_eq!(summary(&check), (Verdict::RefusedSigner, Content::Intact, blocked));
    assert_eq!(check.verdict.level(), Level::Bad);

    book.refusal = |_| Err(Unavailable::Failed("the list is gone".to_owned()));
    let check = check_one_by(&bytes, &book, TEST_ANCHORS)?;
    let unchecked = Some(("Ana Lima", Trust::Unchecked));
    assert_eq!(
        summary(&check),
        (Verdict::UnconfirmedSigner, Content::Intact, unchecked)
    );
    Ok(())
}

/// O emissor que o app traz completa a cadeia que veio sem ele, e sozinho não é uma raiz.
#[test]
fn a_helper_completes_the_chain_and_is_not_its_end() -> TestResult {
    let helper = &sample("absent-issuer.cer")?[..];
    let helpers = &[helper][..];
    let bytes = sample("no-issuer.pdf")?;
    let check = check_one_by(
        &bytes,
        &unaware()?,
        Anchors {
            helpers,
            ..TEST_ANCHORS
        },
    )?;
    let recognized = Some(("Ana Lima", Trust::Recognized));
    assert_eq!(summary(&check), (Verdict::Valid, Content::Intact, recognized));

    let check = check_one_by(&bytes, &unaware()?, Anchors { helpers, ..BRAZILIAN })?;
    let unknown = Some(("Ana Lima", Trust::UnknownIssuer));
    assert_eq!(summary(&check), (Verdict::UnconfirmedSigner, Content::Intact, unknown));
    Ok(())
}

/// A cadeia do emissor de teste não chega às raízes que o app traz.
#[test]
fn a_foreign_chain_does_not_reach_our_roots() -> TestResult {
    let check = check_one(&sample("pkcs7-rsa.pdf")?, &unaware()?)?;
    let unknown = Some(("Ana Lima", Trust::UnknownIssuer));
    assert_eq!(summary(&check), (Verdict::UnconfirmedSigner, Content::Intact, unknown));
    Ok(())
}

/// A raiz de mesmo nome e outra chave não assinou nada do que chega a ela.
#[test]
fn a_root_with_the_name_of_another_confirms_nobody() -> TestResult {
    let mut root = TEST_ROOT.to_vec();
    let modulus = find(&root, &[0x02, 0x82, 0x01, 0x01, 0x00])? + 100;
    root[modulus] ^= 1;
    let roots = &[(&root[..], Authority::IcpBrasil)];
    let check = check_one_by(&sample("pkcs7-rsa.pdf")?, &unaware()?, Anchors { roots, helpers: &[] })?;
    let rejected = Some(("Ana Lima", Trust::Rejected));
    assert_eq!(summary(&check), (Verdict::UnconfirmedSigner, Content::Intact, rejected));
    Ok(())
}

/// A raiz que já venceu não vale, nem para o certificado que ainda está no prazo.
#[test]
fn an_expired_root_confirms_nobody() -> TestResult {
    // A assinatura da raiz em si mesma não se confere: a confiança nela não vem daí.
    let ends_in = |year: &[u8; 2]| replace(TEST_ROOT, b"450101000000Z", &[&year[..], b"0101000000Z"].concat());
    for (year, verdict, trust) in [
        (b"27", Verdict::Valid, Trust::Recognized),
        (b"26", Verdict::UnconfirmedSigner, Trust::Rejected),
    ] {
        let root = ends_in(year)?;
        let roots = &[(&root[..], Authority::IcpBrasil)];
        let check = check_one_by(&sample("pkcs7-rsa.pdf")?, &unaware()?, Anchors { roots, helpers: &[] })?;
        let certificate = check.certificate.as_ref().ok_or("o certificado")?;
        assert_eq!(certificate.period, Period::Current);
        assert_eq!((check.verdict, certificate.trust), (verdict, trust));
    }
    Ok(())
}

/// A conta que o sistema não fez no meio da cadeia deixa a pergunta aberta: não é o mesmo que o
/// elo não bater.
#[test]
fn a_link_the_system_did_not_check_is_not_a_broken_one() -> TestResult {
    // A primeira conta é a do documento, e a cadeia tem duas.
    for (patience, trust) in [(1, Trust::Unchecked), (2, Trust::Unchecked), (3, Trust::Recognized)] {
        let mut book = unaware()?;
        book.patience = patience;
        let check = check_one_by(&sample("pkcs7-rsa.pdf")?, &book, TEST_ANCHORS)?;
        let certificate = check.certificate.ok_or("o certificado")?;
        assert_eq!(certificate.trust, trust, "depois de {patience}");
    }
    Ok(())
}

/// Dezenas de emissores que se emitem uns aos outros: a procura não teria fim útil, e nenhuma
/// conta a fazer.
#[test]
fn the_search_for_a_chain_stops_at_the_deadline() -> TestResult {
    let bytes = value(&sample("no-issuer.pdf")?)?;
    let signed = cms::read(&bytes, Profile::Pkcs7).map_err(|reason| format!("{reason:?}"))?;
    let modulus = find(TEST_ROOT, &[0x02, 0x82, 0x01, 0x01, 0x00])? + 100;
    let mut circle = vec![sample("absent-issuer.cer")?];
    for number in 0..60 {
        let mut issuer = TEST_ROOT.to_vec();
        issuer[modulus] = number;
        circle.push(issuer);
    }
    let others: Vec<_> = circle.iter().map(Vec::as_slice).collect();
    let patience = Duration::from_millis(50);
    let started = Instant::now();
    let answer = to_anchors(
        ChainRequest {
            certificate: signed.signer.raw,
            others: &others,
            at: NOW,
            usage: EMAIL_USAGE,
            deadline: started + patience,
        },
        BRAZILIAN,
        &unaware()?,
    );
    assert!(matches!(answer, Err(Unavailable::TimedOut)), "{answer:?}");
    assert!(started.elapsed() < patience * 20, "{:?}", started.elapsed());
    Ok(())
}

/// Um byte trocado em qualquer dos certificados que vêm na assinatura nunca muda quem se
/// reconhece.
#[test]
fn no_single_change_in_the_certificates_is_recognized() -> TestResult {
    let whole = sample("pkcs7-rsa.pdf")?;
    let bytes = value(&whole)?;
    let signed = cms::read(&bytes, Profile::Pkcs7).map_err(|reason| format!("{reason:?}"))?;
    let book = unaware()?;
    let original = check_one_by(&whole, &book, TEST_ANCHORS)?;
    assert_eq!(original.verdict, Verdict::Valid);
    for certificate in [&[signed.signer.raw][..], &signed.others].concat() {
        let start = find(&bytes, certificate)?;
        for at in (start..start + certificate.len()).step_by(7) {
            let mut changed = bytes.clone();
            changed[at] ^= 1;
            let checks = checks_by(&with_value(&whole, &changed)?, &book, TEST_ANCHORS, clock()).unwrap_or_default();
            let mut found = checks.iter().filter_map(|check| check.certificate.as_ref());
            assert!(!found.any(|found| found.trust.is_confirmed()), "o byte {at}");
        }
    }
    Ok(())
}
