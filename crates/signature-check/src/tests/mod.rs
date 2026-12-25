//! Os arquivos de `samples/`, gerados e assinados por `apps/viewer/scripts/signed-samples.ts`, e
//! o que se conclui de cada um, inteiro e mexido.

mod book;
mod hostile;
mod no_attributes;
mod roots;
mod verdicts;
#[cfg(windows)]
mod windows;

use std::error::Error;
use std::fmt::Write as _;
use std::path::Path;
use std::time::{Duration, Instant};

use pdf_attachments::signatures;

use crate::anchors::{Anchors, Authority};
use crate::platform::Platform;
use crate::{Check, Clock, Content, Judge, Moment, Trust, Verdict, check_by, check_with};

type TestResult = Result<(), Box<dyn Error>>;

/// 1º de junho de 2026, ao meio-dia.
const NOW: Moment = Moment(1_780_315_200);

const TEST_ROOT: &[u8] = include_bytes!("../../samples/root.cer");

/// A raiz de teste no lugar das que o app traz.
const TEST_ANCHORS: Anchors<'static> = Anchors {
    roots: &[(TEST_ROOT, Authority::IcpBrasil)],
    helpers: &[],
};

fn sample(name: &str) -> Result<Vec<u8>, Box<dyn Error>> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("samples").join(name);
    Ok(std::fs::read(path)?)
}

fn clock() -> Clock {
    Clock {
        now: NOW,
        deadline: Instant::now() + Duration::from_mins(1),
    }
}

/// O que se conclui das assinaturas de `bytes`.
fn checks(bytes: &[u8], platform: &impl Platform) -> Result<Vec<Check>, Box<dyn Error>> {
    let signatures = signatures::read(bytes, None)?;
    Ok(check_with(bytes, &signatures.found, platform, clock()))
}

/// O que se conclui das assinaturas de `bytes` quando o app traz as raízes de `anchors`.
fn checks_by(
    bytes: &[u8],
    platform: &impl Platform,
    anchors: Anchors<'_>,
    clock: Clock,
) -> Result<Vec<Check>, Box<dyn Error>> {
    let signatures = signatures::read(bytes, None)?;
    let judge = Judge {
        platform,
        anchors,
        clock,
    };
    Ok(check_by(bytes, &signatures.found, judge))
}

/// O que se conclui da única assinatura de `bytes`.
fn check_one(bytes: &[u8], platform: &impl Platform) -> Result<Check, Box<dyn Error>> {
    only(checks(bytes, platform)?)
}

/// O mesmo, quando o app traz as raízes de `anchors`.
fn check_one_by(bytes: &[u8], platform: &impl Platform, anchors: Anchors<'_>) -> Result<Check, Box<dyn Error>> {
    only(checks_by(bytes, platform, anchors, clock())?)
}

fn only(mut checks: Vec<Check>) -> Result<Check, Box<dyn Error>> {
    assert_eq!(checks.len(), 1, "o arquivo tem uma assinatura");
    checks.pop().ok_or_else(|| "a assinatura".into())
}

/// O veredito, o conteúdo, e o nome e a confiança do certificado, se há um.
type Summary<'a> = (Verdict, Content, Option<(&'a str, Trust)>);

fn summary(check: &Check) -> Summary<'_> {
    let certificate = check
        .certificate
        .as_ref()
        .map(|certificate| (certificate.subject.as_deref().unwrap_or_default(), certificate.trust));
    (check.verdict, check.content, certificate)
}

/// Onde `part` aparece em `bytes` pela primeira vez.
fn find(bytes: &[u8], part: &[u8]) -> Result<usize, Box<dyn Error>> {
    let found = bytes.windows(part.len()).position(|window| window == part);
    found.ok_or_else(|| format!("{} não está no arquivo", String::from_utf8_lossy(part)).into())
}

/// `bytes` com a primeira ocorrência de `from` trocada por `to`, do mesmo tamanho.
fn replace(bytes: &[u8], from: &[u8], to: &[u8]) -> Result<Vec<u8>, Box<dyn Error>> {
    assert_eq!(from.len(), to.len(), "as posições do arquivo não mudam");
    let at = find(bytes, from)?;
    let mut changed = bytes.to_vec();
    changed[at..at + from.len()].copy_from_slice(to);
    Ok(changed)
}

/// Onde está, em `bytes`, o valor em hexadecimal da primeira assinatura.
fn value_range(bytes: &[u8]) -> Result<std::ops::Range<usize>, Box<dyn Error>> {
    let start = find(bytes, b"/Contents <3")? + "/Contents <".len();
    Ok(start..start + find(&bytes[start..], b">")?)
}

/// O CMS da primeira assinatura, sem os zeros que o completam.
fn value(bytes: &[u8]) -> Result<Vec<u8>, Box<dyn Error>> {
    let digits = std::str::from_utf8(&bytes[value_range(bytes)?])?;
    let mut value = (0..digits.len())
        .step_by(2)
        .map(|at| u8::from_str_radix(&digits[at..at + 2], 16))
        .collect::<Result<Vec<_>, _>>()?;
    let length = 4 + usize::from(value[2]) * 256 + usize::from(value[3]);
    value.truncate(length);
    Ok(value)
}

/// `bytes` com outro valor na primeira assinatura.
fn with_value(bytes: &[u8], value: &[u8]) -> Result<Vec<u8>, Box<dyn Error>> {
    let range = value_range(bytes)?;
    let mut digits = String::with_capacity(range.len());
    for byte in value {
        write!(digits, "{byte:02X}")?;
    }
    let mut changed = bytes.to_vec();
    changed[range.clone()].copy_from_slice(format!("{digits:0<width$}", width = range.len()).as_bytes());
    Ok(changed)
}

/// `bytes` com um objeto a mais, gravado depois de tudo.
fn with_addition(bytes: &[u8], number: u32, body: &str) -> Result<Vec<u8>, Box<dyn Error>> {
    let text = String::from_utf8_lossy(bytes);
    let previous = text
        .rsplit_once("startxref\n")
        .and_then(|(_, rest)| rest.lines().next())
        .ok_or("o startxref")?;
    let object = bytes.len();
    let addition = format!("{number} 0 obj\n{body}\nendobj\n");
    let table = object + addition.len();
    let tail = format!(
        "xref\n{number} 1\n{object:010} 00000 n \ntrailer\n<< /Size 20 /Root 1 0 R /Prev {previous} >>\n\
         startxref\n{table}\n%%EOF\n"
    );
    Ok([bytes, addition.as_bytes(), tail.as_bytes()].concat())
}
