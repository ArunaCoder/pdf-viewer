//! O que só o Windows responde: a conta de cada método, e a cadeia até uma raiz.
//!
//! A raiz de teste vale por [`Windows::roots`], e só dentro do teste. Nada se instala no
//! computador que os roda.

use std::io::ErrorKind;
use std::net::TcpListener;
use std::thread::sleep;
use std::time::{Duration, Instant};

use super::{NOW, TestResult, check_one, checks, replace, sample, summary, value, with_addition, with_value};
use crate::certificate::Certificate;
use crate::platform::{ChainRequest, ChainStatus, Platform};
use crate::windows::Windows;
use crate::{Content, DeclaredDate, Period, System, Trust, Verdict};

/// O endereço escrito em `network.pdf` pelo gerador.
const LISTENER: &str = "127.0.0.1:47123";

/// O Windows que confia na raiz de teste.
fn windows() -> Result<Windows, Box<dyn std::error::Error>> {
    Ok(Windows {
        roots: vec![sample("root.cer")?],
        ..Windows::default()
    })
}

#[test]
fn every_method_is_checked_and_a_change_is_seen() -> TestResult {
    for (name, signer) in [
        ("pkcs7-rsa.pdf", "Ana Lima"),
        ("cades-rsa.pdf", "Ana Lima"),
        ("key-id.pdf", "Ana Lima"),
        ("pkcs7-pss.pdf", "Ana Lima"),
        ("cades-p256.pdf", "Célia Nunes"),
        ("cades-p384.pdf", "Célia Nunes"),
        ("cades-p521.pdf", "Célia Nunes"),
        ("client-only.pdf", "Elisa Prado"),
    ] {
        let whole = sample(name)?;
        let certificate = Some((signer, Trust::Trusted));
        let check = check_one(&whole, &windows()?)?;
        assert_eq!(
            summary(&check),
            (Verdict::Valid, Content::Intact, certificate),
            "{name}"
        );

        let changed = replace(&whole, b"favoravel", b"contrario")?;
        let check = check_one(&changed, &windows()?)?;
        assert_eq!(
            summary(&check),
            (Verdict::Altered, Content::Altered, certificate),
            "{name}"
        );

        // Um algarismo no fim da mensagem, que é o fim da assinatura.
        let mut value = value(&whole)?;
        let last = value.len() - 1;
        value[last] ^= 1;
        let check = check_one(&with_value(&whole, &value)?, &windows()?)?;
        assert_eq!(
            summary(&check),
            (Verdict::Mismatched, Content::Mismatched, None),
            "{name}"
        );
    }
    Ok(())
}

#[test]
fn additions_and_later_signatures_are_told() -> TestResult {
    let changed = with_addition(&sample("pkcs7-rsa.pdf")?, 4, "<< /Length 0 >>\nstream\n\nendstream")?;
    assert_eq!(check_one(&changed, &windows()?)?.verdict, Verdict::ChangedAfter);
    let verdicts: Vec<_> = checks(&sample("two-signatures.pdf")?, &windows()?)?
        .iter()
        .map(|check| check.verdict)
        .collect();
    assert_eq!(verdicts, [Verdict::LaterAdditions, Verdict::Valid]);
    Ok(())
}

#[test]
fn the_expired_certificate_is_trusted_for_the_day_it_signed() -> TestResult {
    let check = check_one(&sample("expired.pdf")?, &windows()?)?;
    let certificate = Some(("Davi Melo", Trust::Trusted));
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
    ] {
        let check = check_one(&sample(name)?, &windows()?)?;
        let certificate = Some((signer, trust));
        assert_eq!(
            summary(&check),
            (Verdict::UnconfirmedSigner, Content::Intact, certificate),
            "{name}"
        );
    }
    // O defeito que o Windows dá para estes depende da versão dele; confiança, em nenhuma.
    for name in ["issued-by-a-person.pdf", "old-issuer.pdf"] {
        let check = check_one(&sample(name)?, &windows()?)?;
        let certificate = check.certificate.as_ref().ok_or("o certificado")?;
        assert_ne!(certificate.trust, Trust::Trusted, "{name}");
        assert_eq!(check.verdict, Verdict::UnconfirmedSigner, "{name}");
    }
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
        usage: "1.3.6.1.5.5.7.3.4",
        deadline: Instant::now() + Duration::from_mins(1),
    })?;
    assert_eq!(chain.status, ChainStatus::Trusted);
    assert!(chain.certificates.contains(&bytes.to_vec()));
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
    for windows in [windows()?, Windows::default()] {
        let check = check_one(&bytes, &windows)?;
        let certificate = Some(("Hugo Dias", Trust::UnknownIssuer));
        assert_eq!(
            summary(&check),
            (Verdict::UnconfirmedSigner, Content::Intact, certificate)
        );
    }
    assert!(!was_called(Duration::from_secs(3))?, "a conferência usou a rede");

    let signed = value(&bytes)?;
    let signed = crate::cms::read(&signed, pdf_attachments::signatures::Profile::Pkcs7)
        .map_err(|reason| format!("{reason:?}"))?;
    let online = Windows {
        is_online: true,
        ..Windows::default()
    };
    // O que ele responde não importa, nem se responde.
    drop(online.chain(ChainRequest {
        certificate: signed.signer.raw,
        others: &[],
        at: NOW,
        usage: "1.3.6.1.5.5.7.3.4",
        deadline: Instant::now() + Duration::from_secs(1),
    }));
    assert!(
        was_called(Duration::from_secs(20))?,
        "com a rede ligada, o Windows iria buscar"
    );
    Ok(())
}
