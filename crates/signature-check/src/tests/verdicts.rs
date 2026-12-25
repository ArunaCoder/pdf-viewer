//! O que se conclui de cada tipo de assinatura e de certificado.

use std::time::Instant;

use pdf_attachments::signatures;

use super::book::Book;
use super::{NOW, TestResult, check_one, checks, clock, find, replace, sample, summary, with_addition};
use crate::algorithm::{Curve, Scheme};
use crate::platform::ChainStatus;
use crate::{Changes, Clock, Content, DeclaredDate, Moment, Period, Reason, Trust, Verdict, check_with};

const EMAIL: &str = "1.3.6.1.5.5.7.3.4";
const CLIENT: &str = "1.3.6.1.5.5.7.3.2";

const ANA: Option<(&str, Trust)> = Some(("Ana Lima", Trust::Trusted));

#[test]
fn a_whole_document_with_a_trusted_certificate_is_valid() -> TestResult {
    for name in ["pkcs7-rsa.pdf", "cades-rsa.pdf", "key-id.pdf", "no-attributes.pdf"] {
        let check = check_one(&sample(name)?, &Book::trusting()?)?;
        assert_eq!(summary(&check), (Verdict::Valid, Content::Intact, ANA), "{name}");
        assert_eq!(check.changes, Changes::None);
        let certificate = check.certificate.ok_or("o certificado")?;
        assert_eq!(certificate.issuer.as_deref(), Some("Emissor de Teste"));
        assert_eq!(certificate.not_before.to_string(), "2025-01-01T00:00:00Z");
        assert_eq!(certificate.not_after.to_string(), "2035-01-01T00:00:00Z");
        assert_eq!(certificate.period, Period::Current);
        assert_eq!(certificate.declared_date, Some(DeclaredDate::InPeriod));
    }
    Ok(())
}

/// Um byte a menos, um texto trocado, um nome trocado no dicionário da própria assinatura.
#[test]
fn a_change_in_what_was_signed_is_an_invalid_signature() -> TestResult {
    for name in ["pkcs7-rsa.pdf", "cades-rsa.pdf"] {
        let whole = sample(name)?;
        for (from, to) in [
            ("favoravel", "contrario"),
            ("Nome Declarado", "Nome Declarada"),
            ("D:20260302", "D:20260303"),
            ("%PDF-1.7", "%PDF-1.6"),
        ] {
            let changed = replace(&whole, from.as_bytes(), to.as_bytes())?;
            let check = check_one(&changed, &Book::trusting()?)?;
            assert_eq!(summary(&check), (Verdict::Altered, Content::Altered, ANA), "{from}");
        }
    }
    Ok(())
}

#[test]
fn what_is_added_after_the_signature_is_told_and_is_never_a_valid_one() -> TestResult {
    let page = "<< /Length 0 >>\nstream\n\nendstream";
    let changed = with_addition(&sample("pkcs7-rsa.pdf")?, 4, page)?;
    let check = check_one(&changed, &Book::trusting()?)?;
    assert_eq!(summary(&check), (Verdict::ChangedAfter, Content::Intact, ANA));
    assert_eq!(check.changes, Changes::Uncovered);
    Ok(())
}

#[test]
fn an_addition_is_covered_only_by_a_later_signature_that_holds() -> TestResult {
    let whole = sample("two-signatures.pdf")?;
    let results = |bytes: &[u8]| -> Result<Vec<_>, Box<dyn std::error::Error>> {
        let checks = checks(bytes, &Book::trusting()?)?;
        Ok(checks.iter().map(|check| (check.verdict, check.changes)).collect())
    };
    let valid = (Verdict::Valid, Changes::None);
    let covered = (Verdict::LaterAdditions, Changes::CoveredByLater);
    assert_eq!(results(&whole)?, [covered, valid]);

    // Mexido só no acréscimo: a segunda deixa de valer, e a primeira fica sem quem o abranja.
    let later = replace(&whole, b"D:20260303", b"D:20260304")?;
    let altered = (Verdict::Altered, Changes::None);
    assert_eq!(results(&later)?, [(Verdict::ChangedAfter, Changes::Uncovered), altered]);

    // Um acréscimo depois da segunda também veio depois da primeira, e ninguém o abrange.
    let more = with_addition(&whole, 4, "<< /Length 0 >>\nstream\n\nendstream")?;
    let uncovered = (Verdict::ChangedAfter, Changes::Uncovered);
    assert_eq!(results(&more)?, [uncovered, uncovered]);

    // A segunda de um formato que não se confere: não se sabe, e isso se diz.
    let unknown = replace(&whole, b"/ETSI.CAdES.detached", b"/ETSI.RFC3161       ")?;
    assert_eq!(
        results(&unknown)?,
        [
            (Verdict::LaterAdditions, Changes::CoveredByUnchecked),
            (Verdict::Unchecked, Changes::None),
        ]
    );
    Ok(())
}

#[test]
fn what_cannot_be_checked_says_why() -> TestResult {
    for (name, reason) in [
        ("sha1.pdf", Reason::WeakAlgorithm),
        ("md5.pdf", Reason::WeakAlgorithm),
        ("short-key.pdf", Reason::WeakAlgorithm),
        ("two-signers.pdf", Reason::Malformed),
        ("embedded.pdf", Reason::Malformed),
        ("no-certificate.pdf", Reason::NoCertificate),
        ("pkcs7-pss.pdf", Reason::UnsupportedAlgorithm),
    ] {
        let check = check_one(&sample(name)?, &Book::trusting()?)?;
        let expected = (Verdict::Unchecked, Content::Unchecked(reason), None);
        assert_eq!(summary(&check), expected, "{name}");
    }
    let whole = sample("pkcs7-rsa.pdf")?;
    for (from, to, reason) in [
        ("/adbe.pkcs7.detached", "/adbe.pkcs7.sha1    ", Reason::OtherFormat),
        ("/adbe.pkcs7.detached", "/ETSI.RFC3161       ", Reason::OtherFormat),
        // O PAdES obriga a dizer, no que se assina, qual é o certificado.
        ("/adbe.pkcs7.detached", "/ETSI.CAdES.detached", Reason::Malformed),
        ("/Contents <", "/Contentz <", Reason::UnsoundRange),
    ] {
        let changed = replace(&whole, from.as_bytes(), to.as_bytes())?;
        let check = check_one(&changed, &Book::trusting()?)?;
        let expected = (Verdict::Unchecked, Content::Unchecked(reason), None);
        assert_eq!(summary(&check), expected, "{to}");
    }
    Ok(())
}

/// A resposta do sistema que não veio não vira "inválida".
#[test]
fn a_system_that_does_not_answer_leaves_the_question_open() -> TestResult {
    for (name, scheme, size) in [
        ("cades-p256.pdf", Scheme::Ecdsa(Curve::P256), 64),
        ("cades-p384.pdf", Scheme::Ecdsa(Curve::P384), 96),
        ("cades-p521.pdf", Scheme::Ecdsa(Curve::P521), 132),
    ] {
        let book = Book::trusting()?;
        let check = check_one(&sample(name)?, &book)?;
        let expected = (Verdict::Unchecked, Content::Unchecked(Reason::Unavailable), None);
        assert_eq!(summary(&check), expected, "{name}");
        assert_eq!(book.schemes(), [(scheme, size)], "{name}");
    }
    Ok(())
}

#[test]
fn the_work_stops_at_the_deadline() -> TestResult {
    let bytes = sample("two-signatures.pdf")?;
    let signatures = signatures::read(&bytes, None)?;
    let clock = Clock {
        now: NOW,
        deadline: Instant::now(),
    };
    for check in check_with(&bytes, &signatures.found, &Book::trusting()?, clock) {
        assert_eq!(check.verdict, Verdict::Unchecked);
        assert_eq!(check.content, Content::Unchecked(Reason::TimedOut));
    }
    Ok(())
}

#[test]
fn without_a_trusted_issuer_the_signer_is_not_confirmed() -> TestResult {
    for (status, trust) in [
        (ChainStatus::Unknown, Trust::UnknownIssuer),
        (ChainStatus::Blocked, Trust::Blocked),
        (ChainStatus::WrongUsage, Trust::NotForSigning),
        (ChainStatus::Expired, Trust::Rejected),
        (ChainStatus::Broken, Trust::Rejected),
    ] {
        let answer: fn(&str) -> ChainStatus = match status {
            ChainStatus::Unknown => |_| ChainStatus::Unknown,
            ChainStatus::Blocked => |_| ChainStatus::Blocked,
            ChainStatus::WrongUsage => |_| ChainStatus::WrongUsage,
            ChainStatus::Expired => |_| ChainStatus::Expired,
            ChainStatus::Broken | ChainStatus::Trusted => |_| ChainStatus::Broken,
        };
        let check = check_one(&sample("pkcs7-rsa.pdf")?, &Book::new(answer)?)?;
        // O que o Windows recusa não é só falta de confirmação.
        let verdict = if trust == Trust::Blocked {
            Verdict::RefusedSigner
        } else {
            Verdict::UnconfirmedSigner
        };
        let expected = (verdict, Content::Intact, Some(("Ana Lima", trust)));
        assert_eq!(summary(&check), expected);
    }
    // O que o sistema de mentira descobre sozinho, sem que o teste mande.
    for (name, trust) in [
        ("self-signed.pdf", Trust::SelfSigned),
        ("no-issuer.pdf", Trust::UnknownIssuer),
    ] {
        let check = check_one(&sample(name)?, &Book::trusting()?)?;
        let expected = (Verdict::UnconfirmedSigner, Content::Intact, Some(("Ana Lima", trust)));
        assert_eq!(summary(&check), expected, "{name}");
    }
    Ok(())
}

/// Mesmo que o sistema diga que confia.
#[test]
fn a_trusted_chain_with_a_weak_link_or_without_the_signer_confirms_nobody() -> TestResult {
    let check = check_one(&sample("old-issuer.pdf")?, &Book::trusting()?)?;
    let weak = Some(("Fábio Costa", Trust::WeakAlgorithm));
    assert_eq!(summary(&check), (Verdict::UnconfirmedSigner, Content::Intact, weak));

    let mut book = Book::trusting()?;
    book.has_signer = false;
    let check = check_one(&sample("pkcs7-rsa.pdf")?, &book)?;
    let unchecked = Some(("Ana Lima", Trust::Unchecked));
    assert_eq!(
        summary(&check),
        (Verdict::UnconfirmedSigner, Content::Intact, unchecked)
    );
    Ok(())
}

#[test]
fn the_certificate_must_be_meant_for_signing() -> TestResult {
    for (name, holder) in [
        ("not-for-signing.pdf", "servidor.exemplo"),
        ("site.pdf", "www.exemplo"),
        ("site-any-usage.pdf", "www.exemplo"),
    ] {
        let book = Book::trusting()?;
        let check = check_one(&sample(name)?, &book)?;
        let certificate = Some((holder, Trust::NotForSigning));
        assert_eq!(
            summary(&check),
            (Verdict::UnconfirmedSigner, Content::Intact, certificate)
        );
        assert!(book.asked().is_empty(), "{name}: não há uso por que perguntar");
    }

    let asked = |name: &str, book: &Book| -> Result<Vec<&str>, Box<dyn std::error::Error>> {
        assert_eq!(check_one(&sample(name)?, book)?.verdict, Verdict::Valid);
        Ok(book.asked().into_iter().map(|(usage, _)| usage).collect())
    };
    assert_eq!(asked("client-only.pdf", &Book::trusting()?)?, [CLIENT]);
    assert_eq!(asked("pkcs7-rsa.pdf", &Book::trusting()?)?, [EMAIL]);
    // A raiz que só vale para autenticar ainda serve ao certificado que autentica, diga o Windows
    // dos outros usos o que disser.
    let answers: [fn(&str) -> ChainStatus; 2] = [
        |usage| {
            if usage == CLIENT {
                ChainStatus::Trusted
            } else {
                ChainStatus::WrongUsage
            }
        },
        |usage| {
            if usage == CLIENT {
                ChainStatus::Trusted
            } else {
                ChainStatus::Unknown
            }
        },
    ];
    for answer in answers {
        assert_eq!(asked("pkcs7-rsa.pdf", &Book::new(answer)?)?, [EMAIL, CLIENT]);
    }
    Ok(())
}

/// O prazo se confere hoje e na data declarada. A confiança se pergunta por hoje, e só pela data
/// declarada se o certificado já venceu.
#[test]
fn the_certificate_must_be_in_its_period_today_and_when_it_signed() -> TestResult {
    let signed_in_2026 = Moment(1_772_457_300);
    let signed_in_2023 = Moment(1_685_625_300);
    let first_day = Moment(1_735_689_600);
    let last_day = Moment(2_051_222_400);
    let day = 24 * 60 * 60;
    let (inside, outside) = (DeclaredDate::InPeriod, DeclaredDate::OutOfPeriod);
    let two_days_before = Moment(signed_in_2026.0 - 2 * day);
    for (name, now, period, declared, asked) in [
        ("pkcs7-rsa.pdf", NOW, Period::Current, inside, NOW),
        ("expired.pdf", NOW, Period::Expired, inside, signed_in_2023),
        ("dated-before.pdf", NOW, Period::Current, outside, NOW),
        // O relógio de hoje, antes da data declarada: um dia se tolera, dois não.
        (
            "pkcs7-rsa.pdf",
            Moment(signed_in_2026.0 - day),
            Period::Current,
            inside,
            Moment(signed_in_2026.0 - day),
        ),
        (
            "pkcs7-rsa.pdf",
            two_days_before,
            Period::Current,
            DeclaredDate::InFuture,
            two_days_before,
        ),
        (
            "pkcs7-rsa.pdf",
            Moment(0),
            Period::NotYetValid,
            DeclaredDate::InFuture,
            first_day,
        ),
        (
            "dated-before.pdf",
            Moment(last_day.0 + 1),
            Period::Expired,
            outside,
            last_day,
        ),
    ] {
        let bytes = sample(name)?;
        let signatures = signatures::read(&bytes, None)?;
        let book = Book::trusting()?;
        let clock = Clock { now, ..clock() };
        let checks = check_with(&bytes, &signatures.found, &book, clock);
        let check = checks.first().ok_or("a assinatura")?;
        let certificate = check.certificate.as_ref().ok_or("o certificado")?;
        let case = format!("{name} em {now}");
        assert_eq!(certificate.period, period, "{case}");
        assert_eq!(certificate.declared_date, Some(declared), "{case}");
        assert_eq!(certificate.trust, Trust::Trusted, "{case}");
        let expected = if period == Period::Current && declared == inside {
            Verdict::Valid
        } else {
            Verdict::OutOfDate
        };
        assert_eq!(check.verdict, expected, "{case}");
        assert_eq!(book.asked().first().map(|&(_, at)| at), Some(asked), "{case}");
    }

    // Sem data declarada, só hoje conta.
    let mut undated = sample("pkcs7-rsa.pdf")?;
    let at = find(&undated, b"/M (D:")?;
    undated[at + 1] = b'X';
    let check = check_one(&undated, &Book::trusting()?)?;
    let certificate = check.certificate.ok_or("o certificado")?;
    assert_eq!(certificate.declared_date, None);
    Ok(())
}
