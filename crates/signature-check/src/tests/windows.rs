//! O que só o Windows responde: a conta de cada método, e a cadeia até uma raiz que ele conhece.
//!
//! A raiz de teste entra no lugar das que o app traz. No computador que os roda nada passa a ser
//! de confiança: um emissor de teste entra na lista dos recusados, e sai dela no fim.

use std::error::Error;
use std::io::ErrorKind;
use std::net::TcpListener;
use std::path::Path;
use std::process::Command;
use std::thread::sleep;
use std::time::{Duration, Instant};

use pdf_attachments::signatures::Profile;

use super::roots::is_issued_by;
use super::{
    NOW, TEST_ANCHORS, TestResult, check_one, check_one_by, checks_by, clock, replace, sample, summary, value,
    with_addition, with_value,
};
use crate::algorithm::Scheme;
use crate::anchors::{Anchors, BRAZILIAN, HELPERS, ROOTS};
use crate::certificate::{Certificate, EMAIL_USAGE};
use crate::cms::{self, Covered};
use crate::platform::{ChainRequest, ChainStatus, Message, Platform};
use crate::windows::Windows;
use crate::{Content, DeclaredDate, Period, System, Trust, Verdict};

/// O endereço escrito em `network.pdf` pelo gerador.
const LISTENER: &str = "127.0.0.1:47123";

/// O que se conclui de cada arquivo inteiro, com o texto trocado e com a assinatura trocada. Os
/// métodos se conferem todos antes de comparar, para a falha de um não esconder a dos outros.
#[test]
fn every_method_is_checked_and_a_change_is_seen() -> TestResult {
    let (mut found, mut expected) = (Vec::new(), Vec::new());
    for (name, signer) in [
        ("pkcs7-rsa.pdf", "Ana Lima"),
        ("cades-rsa.pdf", "Ana Lima"),
        ("key-id.pdf", "Ana Lima"),
        ("cades-p256.pdf", "Célia Nunes"),
        ("cades-p384.pdf", "Célia Nunes"),
        ("cades-p521.pdf", "Célia Nunes"),
        ("client-only.pdf", "Elisa Prado"),
    ] {
        let whole = sample(name)?;
        let changed = replace(&whole, b"favoravel", b"contrario")?;
        // Um algarismo no fim da mensagem, que é o fim da assinatura.
        let mut value = value(&whole)?;
        let last = value.len() - 1;
        value[last] ^= 1;
        let forged = with_value(&whole, &value)?;

        let certificate = Some((signer, Trust::Recognized));
        for (case, bytes, conclusion) in [
            ("inteiro", whole, (Verdict::Valid, Content::Intact, certificate)),
            (
                "texto trocado",
                changed,
                (Verdict::Altered, Content::Altered, certificate),
            ),
            (
                "assinatura trocada",
                forged,
                (Verdict::Mismatched, Content::Mismatched, None),
            ),
        ] {
            let check = check_one_by(&bytes, &Windows::default(), TEST_ANCHORS)?;
            found.push(format!("{name}, {case}: {:?}", summary(&check)));
            expected.push(format!("{name}, {case}: {conclusion:?}"));
        }
    }
    assert_eq!(found, expected);
    Ok(())
}

/// O documento inteiro chega à conta já resumido, e a resposta tem de ser a mesma.
#[test]
fn the_digest_of_the_message_gives_the_same_answer_as_the_message() -> TestResult {
    let (mut found, mut expected) = (Vec::new(), Vec::new());
    for name in [
        "pkcs7-rsa.pdf",
        "cades-rsa.pdf",
        "cades-p256.pdf",
        "cades-p384.pdf",
        "cades-p521.pdf",
    ] {
        let value = value(&sample(name)?)?;
        let signed = cms::read(&value, Profile::Pkcs7).map_err(|reason| format!("{reason:?}"))?;
        let Covered::Attributes { message, .. } = &signed.covered else {
            return Err("os atributos".into());
        };
        let key = signed.signer.key().map_err(|reason| format!("{reason:?}"))?;
        let scheme = Scheme::of(signed.algorithm, signed.digest, key).map_err(|reason| format!("{reason:?}"))?;
        let signature = scheme
            .plain_signature(signed.signature, key)
            .map_err(|reason| format!("{reason:?}"))?;
        let mut digest = signed.digest.compute_short(message);
        for answer in [true, false] {
            let holds =
                Windows::default().verifies(scheme, signed.signer.key.raw, Message::Digest(&digest), &signature)?;
            found.push((name, holds));
            expected.push((name, answer));
            digest[0] ^= 1;
        }
    }
    assert_eq!(found, expected);
    Ok(())
}

#[test]
fn a_signature_without_attributes_is_of_the_document_itself() -> TestResult {
    let whole = sample("no-attributes.pdf")?;
    let certificate = Some(("Ana Lima", Trust::Recognized));
    let check = check_one_by(&whole, &Windows::default(), TEST_ANCHORS)?;
    assert_eq!(summary(&check), (Verdict::Valid, Content::Intact, certificate));

    let changed = replace(&whole, b"favoravel", b"contrario")?;
    let check = check_one_by(&changed, &Windows::default(), TEST_ANCHORS)?;
    assert_eq!(summary(&check), (Verdict::Mismatched, Content::Mismatched, None));
    Ok(())
}

#[test]
fn additions_and_later_signatures_are_told() -> TestResult {
    let changed = with_addition(&sample("pkcs7-rsa.pdf")?, 4, "<< /Length 0 >>\nstream\n\nendstream")?;
    let check = check_one_by(&changed, &Windows::default(), TEST_ANCHORS)?;
    assert_eq!(check.verdict, Verdict::ChangedAfter);
    let twice = sample("two-signatures.pdf")?;
    let verdicts: Vec<_> = checks_by(&twice, &Windows::default(), TEST_ANCHORS, clock())?
        .iter()
        .map(|check| check.verdict)
        .collect();
    assert_eq!(verdicts, [Verdict::LaterAdditions, Verdict::Valid]);
    Ok(())
}

#[test]
fn the_expired_certificate_is_trusted_for_the_day_it_signed() -> TestResult {
    let check = check_one_by(&sample("expired.pdf")?, &Windows::default(), TEST_ANCHORS)?;
    let certificate = Some(("Davi Melo", Trust::Recognized));
    assert_eq!(summary(&check), (Verdict::OutOfDate, Content::Intact, certificate));
    let certificate = check.certificate.ok_or("o certificado")?;
    assert_eq!(certificate.period, Period::Expired);
    assert_eq!(certificate.declared_date, Some(DeclaredDate::InPeriod));
    Ok(())
}

/// O certificado que uma pessoa emitiu com o dela não vale, por mais que a cadeia chegue à raiz.
#[test]
fn the_signer_is_confirmed_only_by_a_sound_chain() -> TestResult {
    for (name, signer, trust) in [
        ("no-issuer.pdf", "Ana Lima", Trust::UnknownIssuer),
        ("self-signed.pdf", "Ana Lima", Trust::SelfSigned),
        ("not-for-signing.pdf", "servidor.exemplo", Trust::NotForSigning),
        ("site.pdf", "www.exemplo", Trust::NotForSigning),
        ("site-any-usage.pdf", "www.exemplo", Trust::NotForSigning),
    ] {
        let check = check_one_by(&sample(name)?, &Windows::default(), TEST_ANCHORS)?;
        let certificate = Some((signer, trust));
        assert_eq!(
            summary(&check),
            (Verdict::UnconfirmedSigner, Content::Intact, certificate),
            "{name}"
        );
    }
    // O defeito que o Windows dá para estes depende da versão dele; confiança, em nenhuma.
    for name in [
        "issued-by-a-person.pdf",
        "issued-without-power.pdf",
        "email-out-of-limits.pdf",
        "old-issuer.pdf",
    ] {
        let check = check_one_by(&sample(name)?, &Windows::default(), TEST_ANCHORS)?;
        let certificate = check.certificate.as_ref().ok_or("o certificado")?;
        assert!(!certificate.trust.is_confirmed(), "{name}");
        assert_eq!(check.verdict, Verdict::UnconfirmedSigner, "{name}");
    }
    Ok(())
}

/// Um certificado de `samples/` na lista "Certificados Não Confiáveis" desta pessoa, enquanto
/// durar.
struct Refusal {
    /// O nome do titular, por que ele se acha para o tirar.
    holder: &'static str,
}

impl Refusal {
    fn of(name: &str, holder: &'static str) -> Result<Self, Box<dyn Error>> {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("samples").join(name);
        let added = Command::new("certutil")
            .args(["-user", "-f", "-addstore", "Disallowed"])
            .arg(path)
            .output()?;
        let refusal = Self { holder };
        if added.status.success() {
            Ok(refusal)
        } else {
            Err(String::from_utf8_lossy(&added.stdout).into())
        }
    }
}

impl Drop for Refusal {
    fn drop(&mut self) {
        let removed = Command::new("certutil")
            .args(["-user", "-delstore", "Disallowed", self.holder])
            .output();
        // O teste já deu a resposta dele, e um emissor de teste recusado não atrapalha ninguém.
        drop(removed);
    }
}

/// O emissor que a pessoa ou a empresa mandou recusar não vale, chegue ele à raiz que chegar,
/// venha ele no arquivo ou no app.
#[test]
fn what_this_computer_refuses_is_not_recognized() -> TestResult {
    let helper = &sample("refused-issuer.cer")?[..];
    let answers = || -> Result<Vec<_>, Box<dyn Error>> {
        let mut answers = Vec::new();
        for (name, helpers) in [
            ("refused-issuer.pdf", &[][..]),
            ("refused-issuer-absent.pdf", &[helper][..]),
        ] {
            let anchors = Anchors {
                helpers,
                ..TEST_ANCHORS
            };
            let check = check_one_by(&sample(name)?, &Windows::default(), anchors)?;
            answers.push((
                name,
                check.verdict,
                check.certificate.map(|certificate| certificate.trust),
            ));
        }
        Ok(answers)
    };
    let both =
        |verdict, trust| ["refused-issuer.pdf", "refused-issuer-absent.pdf"].map(|name| (name, verdict, Some(trust)));
    assert_eq!(answers()?, both(Verdict::Valid, Trust::Recognized));
    {
        let _refusal = Refusal::of("refused-issuer.cer", "Emissor Recusado")?;
        assert_eq!(answers()?, both(Verdict::RefusedSigner, Trust::Blocked));
    }
    assert_eq!(answers()?, both(Verdict::Valid, Trust::Recognized));
    Ok(())
}

/// O programa, e não o teste: as raízes são as do computador.
#[test]
fn this_computer_does_not_know_the_test_root() -> TestResult {
    let check = check_one(&sample("pkcs7-rsa.pdf")?, &System::default())?;
    let certificate = Some(("Ana Lima", Trust::UnknownIssuer));
    assert_eq!(
        summary(&check),
        (Verdict::UnconfirmedSigner, Content::Intact, certificate)
    );
    Ok(())
}

/// A raiz da própria Microsoft, que todo Windows tem: a confiança do computador chega aqui.
#[test]
fn this_computer_trusts_its_own_roots() -> TestResult {
    let bytes = include_bytes!("microsoft-root.cer");
    let root = Certificate::read(bytes).map_err(|_| "a raiz da Microsoft")?;
    assert!(root.is_self_issued());
    let chain = System::default().chain(ChainRequest {
        certificate: bytes,
        others: &[],
        at: NOW,
        usage: EMAIL_USAGE,
        deadline: Instant::now() + Duration::from_mins(1),
    })?;
    assert_eq!(chain.status, ChainStatus::Trusted);
    assert!(chain.certificates.contains(&bytes.to_vec()));
    Ok(())
}

/// O Windows faz a conta das cadeias de verdade: a de cada raiz consigo mesma, e a de cada emissor
/// que vem no app com quem o emitiu.
#[test]
fn the_real_chains_hold() -> TestResult {
    let roots = ROOTS.map(|(root, _)| root);
    let gov_br = roots[2];
    let [intermediate, last] = HELPERS;
    let links = roots
        .map(|root| (root, root))
        .into_iter()
        .chain([(intermediate, gov_br), (last, intermediate)]);
    for (certificate, issuer) in links {
        let read = |bytes| Certificate::read(bytes).map_err(|_| "o certificado");
        let (certificate, issuer) = (read(certificate)?, read(issuer)?);
        let name = certificate.subject_name().unwrap_or_default();
        assert!(is_issued_by(&certificate, &issuer, &Windows::default())?, "{name}");
    }
    Ok(())
}

/// O certificado de `network.pdf` diz onde baixar o emissor, a lista de revogação e a resposta
/// sobre ele. Ninguém pode ir lá.
///
/// A segunda metade liga a rede de propósito: se o Windows não fosse buscar nada nem assim, a
/// primeira não provaria coisa alguma.
#[test]
fn nothing_is_fetched_from_the_network() -> TestResult {
    let listener = TcpListener::bind(LISTENER)?;
    listener.set_nonblocking(true)?;
    let was_called = |patience: Duration| -> Result<bool, std::io::Error> {
        let limit = Instant::now() + patience;
        loop {
            match listener.accept() {
                Ok(_) => return Ok(true),
                Err(error) if error.kind() != ErrorKind::WouldBlock => return Err(error),
                Err(_) if Instant::now() >= limit => return Ok(false),
                Err(_) => sleep(Duration::from_millis(50)),
            }
        }
    };
    let bytes = sample("network.pdf")?;
    for anchors in [TEST_ANCHORS, BRAZILIAN] {
        let check = check_one_by(&bytes, &Windows::default(), anchors)?;
        let certificate = Some(("Hugo Dias", Trust::UnknownIssuer));
        assert_eq!(
            summary(&check),
            (Verdict::UnconfirmedSigner, Content::Intact, certificate)
        );
    }
    assert!(!was_called(Duration::from_secs(3))?, "a conferência usou a rede");

    let signed = value(&bytes)?;
    let signed = cms::read(&signed, Profile::Pkcs7).map_err(|reason| format!("{reason:?}"))?;
    let online = Windows { is_online: true };
    // O que ele responde não importa, nem se responde.
    drop(online.chain(ChainRequest {
        certificate: signed.signer.raw,
        others: &[],
        at: NOW,
        usage: EMAIL_USAGE,
        deadline: Instant::now() + Duration::from_secs(1),
    }));
    assert!(
        was_called(Duration::from_secs(20))?,
        "com a rede ligada, o Windows iria buscar"
    );
    Ok(())
}
