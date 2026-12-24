//! Se as assinaturas digitais de um PDF conferem.
//!
//! São três perguntas, e as respostas não se misturam:
//!
//! 1. **O conteúdo** ([`Content`]): o que está no arquivo é o que foi assinado?
//! 2. **O certificado** ([`CertificateCheck`]): de quem ele é, quem o emitiu, se está no prazo e
//!    se chega a um emissor em que o Windows confia.
//! 3. **As alterações posteriores** ([`Changes`]): há algo no arquivo que veio depois?
//!
//! [`Verdict`] as resume numa frase, a do problema mais grave.
//!
//! # A régua
//!
//! Dizer "confere" de uma assinatura que não vale é o pior erro possível, e dizer "inválida" de
//! uma boa é o segundo. Por isso cada veredito tem de ser alcançado, e nenhum é o que sobra:
//!
//! - [`Verdict::Valid`] pede as três respostas boas ao mesmo tempo;
//! - [`Verdict::Altered`] e [`Verdict::Mismatched`] só saem de uma conta feita até o fim que deu
//!   diferente;
//! - tudo o mais é [`Verdict::Unchecked`], com o motivo ([`Reason`]).
//!
//! O nome de quem assinou sai do certificado, e nunca do que o arquivo declara. Ainda assim ele
//! só está confirmado quando a confiança é [`Trust::Trusted`]: qualquer um faz um certificado com
//! o nome que quiser.
//!
//! # O que não se confere
//!
//! A **revogação**: saber se o certificado foi cancelado antes da hora pede a rede, e o app não a
//! usa. O **carimbo de tempo**: a data é a que o arquivo declara. As **alterações permitidas** de
//! um documento assinado: qualquer acréscimo é dito, sem julgar se podia.
//!
//! # O arquivo é entrada hostil
//!
//! A leitura do CMS ([`cms`]) e do certificado ([`certificate`]) recusa toda forma que admita
//! duas interpretações, e o trabalho tem prazo.

mod algorithm;
mod certificate;
mod cms;
mod der;
mod moment;
mod platform;
mod system;
#[cfg(windows)]
mod windows;

#[cfg(test)]
mod tests;

use std::time::Instant;

use pdf_attachments::signatures::{Coverage, Detached, Seal, Signature};

pub use algorithm::{Curve, Digest, Scheme};
pub use moment::Moment;
pub use platform::{Chain, ChainRequest, ChainStatus, Platform, Unavailable};

use algorithm::Key;
use certificate::Certificate;
use cms::Signed;
use der::Malformed;
use system::System;

/// O quanto o relógio de quem assinou pode estar adiantado sem que a data seja estranha.
const CLOCK_SLACK_SECONDS: i64 = 24 * 60 * 60;

/// O que se apurou de uma assinatura.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Check {
    /// O resumo das três respostas.
    pub verdict: Verdict,
    /// Se o conteúdo é o que foi assinado.
    pub content: Content,
    /// De quem é o certificado. `None` quando não se provou que a assinatura foi feita com ele.
    pub certificate: Option<CertificateCheck>,
    /// O que veio depois dela.
    pub changes: Changes,
}

/// O que há no arquivo além do que a assinatura abrange. É a [`Coverage`], sabendo-se agora se a
/// assinatura seguinte vale.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Changes {
    /// Nada.
    None,
    /// Acréscimos posteriores, e uma assinatura seguinte, que confere, os abrange.
    CoveredByLater,
    /// Acréscimos posteriores, e a assinatura seguinte que os abrange não pôde ser conferida.
    CoveredByUnchecked,
    /// Acréscimos posteriores que nenhuma assinatura que valha abrange.
    Uncovered,
    /// Conteúdo no meio do que ela diz abranger.
    Inside,
}

/// A resposta numa frase: a do problema mais grave.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    /// O arquivo é o que foi assinado, inteiro, e o Windows confia no certificado, que está no
    /// prazo.
    Valid,
    /// Confere, e depois o documento recebeu acréscimos que outra assinatura diz abranger.
    LaterAdditions,
    /// O conteúdo assinado confere, mas o arquivo mudou depois.
    ChangedAfter,
    /// O conteúdo confere, mas não se confirma de quem é a assinatura.
    UnconfirmedSigner,
    /// O conteúdo confere, mas o certificado está ou estava fora do prazo.
    OutOfDate,
    /// O conteúdo não é o que foi assinado.
    Altered,
    /// A assinatura não foi feita com o certificado que a acompanha.
    Mismatched,
    /// Não deu para conferir.
    Unchecked,
}

impl Verdict {
    /// O peso do veredito, que escolhe o ícone e a cor.
    #[must_use]
    pub const fn level(self) -> Level {
        match self {
            Self::Valid => Level::Good,
            Self::LaterAdditions | Self::ChangedAfter | Self::UnconfirmedSigner | Self::OutOfDate => Level::Caution,
            Self::Altered | Self::Mismatched => Level::Bad,
            Self::Unchecked => Level::Unknown,
        }
    }
}

/// O peso de um veredito.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Level {
    /// Tudo confere.
    Good,
    /// Confere em parte: há o que a pessoa precisa saber.
    Caution,
    /// Não confere.
    Bad,
    /// Não se sabe.
    Unknown,
}

/// Se o conteúdo é o que foi assinado.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Content {
    /// É, e a assinatura foi feita com o certificado que a acompanha.
    Intact,
    /// Não é.
    Altered,
    /// A assinatura não bate com o certificado, e dela não se conclui nada.
    Mismatched,
    /// Não se sabe.
    Unchecked(Reason),
}

/// Por que não deu para conferir.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reason {
    /// Uma assinatura de formato que o app não confere, ou um carimbo de tempo.
    OtherFormat,
    /// Não há certeza de que parte do arquivo foi assinada.
    UnsoundRange,
    /// Os dados da assinatura não seguem o padrão, ou admitem mais de uma leitura.
    Malformed,
    /// O arquivo não traz o certificado de quem assinou.
    NoCertificate,
    /// O método é antigo, e já não prova que o conteúdo é o mesmo.
    WeakAlgorithm,
    /// O método é um que o app não sabe conferir.
    UnsupportedAlgorithm,
    /// O tempo acabou.
    TimedOut,
    /// O Windows não respondeu.
    Unavailable,
}

impl From<Malformed> for Reason {
    fn from(_: Malformed) -> Self {
        Self::Malformed
    }
}

impl From<Unavailable> for Reason {
    fn from(error: Unavailable) -> Self {
        log::warn!("a signature could not be checked: {error}");
        match error {
            Unavailable::TimedOut => Self::TimedOut,
            Unavailable::Failed(_) => Self::Unavailable,
        }
    }
}

/// O certificado de quem assinou.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CertificateCheck {
    /// O nome do titular, que só está confirmado se `trust` for [`Trust::Trusted`].
    pub subject: Option<String>,
    /// Quem o emitiu, segundo ele.
    pub issuer: Option<String>,
    /// O primeiro instante do prazo.
    pub not_before: Moment,
    /// O último instante do prazo.
    pub not_after: Moment,
    /// Se está no prazo agora.
    pub period: Period,
    /// Onde a data que o arquivo declara cai no prazo, quando ele declara uma.
    pub declared_date: Option<DeclaredDate>,
    /// Se o Windows confia nele para assinar.
    pub trust: Trust,
}

impl CertificateCheck {
    /// Se está no prazo hoje, e estava na data declarada.
    fn is_in_period(&self) -> bool {
        self.period == Period::Current && self.declared_date.is_none_or(|date| date == DeclaredDate::InPeriod)
    }
}

/// Onde o dia de hoje cai no prazo de um certificado.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Period {
    /// Dentro.
    Current,
    /// Depois do fim.
    Expired,
    /// Antes do começo.
    NotYetValid,
}

/// Onde a data declarada da assinatura cai no prazo de um certificado.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeclaredDate {
    /// Dentro.
    InPeriod,
    /// Fora.
    OutOfPeriod,
    /// Ainda não chegou, e por isso não pode ser a de uma assinatura que já existe.
    InFuture,
}

/// Se o Windows confia no certificado para assinar um documento.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Trust {
    /// Confia.
    Trusted,
    /// Não conhece quem o emitiu.
    UnknownIssuer,
    /// O próprio titular o emitiu.
    SelfSigned,
    /// Foi emitido para outra coisa, e não para assinar.
    NotForSigning,
    /// Ele, ou o de um emissor, foi assinado com um método antigo.
    WeakAlgorithm,
    /// O Windows o tem como revogado.
    Blocked,
    /// O Windows achou um defeito no caminho até o emissor.
    Rejected,
    /// O Windows não respondeu.
    Unchecked,
}

/// O relógio da conferência.
#[derive(Debug, Clone, Copy)]
pub struct Clock {
    /// A data de hoje.
    pub now: Moment,
    /// Quando parar. O que faltar fica por conferir.
    pub deadline: Instant,
}

/// Confere `signatures`, lidas de `bytes` por [`pdf_attachments::signatures::read`], na mesma
/// ordem.
///
/// Fora do Windows, nenhuma se confere: o motivo é [`Reason::Unavailable`].
#[must_use]
pub fn check(bytes: &[u8], signatures: &[Signature], clock: Clock) -> Vec<Check> {
    check_with(bytes, signatures, &System::default(), clock)
}

/// [`check`] com outro sistema no lugar do Windows.
#[must_use]
pub fn check_with(bytes: &[u8], signatures: &[Signature], platform: &impl Platform, clock: Clock) -> Vec<Check> {
    let mut found: Vec<Check> = Vec::with_capacity(signatures.len());
    // Da última para a primeira: o acréscimo só está abrangido se a assinatura seguinte vale.
    for signature in signatures.iter().rev() {
        let (content, certificate) = examine(bytes, signature, platform, clock);
        let changes = match signature.coverage {
            Coverage::WholeDocument => Changes::None,
            Coverage::BeforeLaterSignature => covered_by_later(&found),
            Coverage::ChangedAfter => Changes::Uncovered,
            Coverage::Incomplete => Changes::Inside,
        };
        found.push(Check {
            verdict: verdict(content, certificate.as_ref(), changes),
            content,
            certificate,
            changes,
        });
    }
    found.reverse();
    found
}

/// O que as assinaturas seguintes, `later`, garantem do que veio antes delas.
fn covered_by_later(later: &[Check]) -> Changes {
    let has = |wanted: fn(Content) -> bool| later.iter().any(|check| wanted(check.content));
    if has(|content| content == Content::Intact) {
        Changes::CoveredByLater
    } else if has(|content| matches!(content, Content::Unchecked(_))) {
        Changes::CoveredByUnchecked
    } else {
        Changes::Uncovered
    }
}

fn verdict(content: Content, certificate: Option<&CertificateCheck>, changes: Changes) -> Verdict {
    match content {
        Content::Altered => return Verdict::Altered,
        Content::Mismatched => return Verdict::Mismatched,
        Content::Unchecked(_) => return Verdict::Unchecked,
        Content::Intact => {}
    }
    let Some(certificate) = certificate else {
        return Verdict::Unchecked;
    };
    if changes == Changes::Inside {
        Verdict::Unchecked
    } else if changes == Changes::Uncovered {
        Verdict::ChangedAfter
    } else if certificate.trust != Trust::Trusted {
        Verdict::UnconfirmedSigner
    } else if !certificate.is_in_period() {
        Verdict::OutOfDate
    } else if changes == Changes::None {
        Verdict::Valid
    } else {
        Verdict::LaterAdditions
    }
}

/// O conteúdo e o certificado de uma assinatura.
fn examine(
    bytes: &[u8],
    signature: &Signature,
    platform: &impl Platform,
    clock: Clock,
) -> (Content, Option<CertificateCheck>) {
    let seal = match &signature.seal {
        Seal::Detached(seal) => seal,
        Seal::OtherFormat => return (Content::Unchecked(Reason::OtherFormat), None),
        Seal::Unsound => return (Content::Unchecked(Reason::UnsoundRange), None),
    };
    let Some(value) = seal.value(bytes) else {
        return (Content::Unchecked(Reason::Malformed), None);
    };
    let signed = match cms::read(&value, seal.profile) {
        Ok(signed) => signed,
        Err(reason) => return (Content::Unchecked(reason), None),
    };
    let content = match compare(bytes, seal, &signed, platform, clock) {
        Ok(content) => content,
        Err(reason) => return (Content::Unchecked(reason), None),
    };
    // Sem a prova de que a assinatura é da chave dele, o certificado é só um arquivo ao lado.
    let certificate = (content != Content::Mismatched).then(|| {
        let declared = signature.signed_at.map(|date| Moment(date.unix_seconds()));
        examine_certificate(&signed, declared, platform, clock)
    });
    (content, certificate)
}

/// Refaz as duas contas: a do resumo do arquivo e a da assinatura sobre ele.
fn compare(
    bytes: &[u8],
    seal: &Detached,
    signed: &Signed<'_>,
    platform: &impl Platform,
    clock: Clock,
) -> Result<Content, Reason> {
    let key = signed.signer.key()?;
    let scheme = Scheme::of(signed.algorithm, signed.digest, key)?;
    let signature = scheme.plain_signature(signed.signature, key)?;
    let digest = signed.digest.compute(&seal.signed(bytes), clock.deadline)?;
    if !platform.verifies(scheme, signed.signer.key.raw, &signed.message, &signature)? {
        return Ok(Content::Mismatched);
    }
    Ok(if digest == signed.declared_digest {
        Content::Intact
    } else {
        Content::Altered
    })
}

fn examine_certificate(
    signed: &Signed<'_>,
    declared: Option<Moment>,
    platform: &impl Platform,
    clock: Clock,
) -> CertificateCheck {
    let holder = &signed.signer;
    let latest = Moment(clock.now.0.saturating_add(CLOCK_SLACK_SECONDS));
    let declared_date = declared.map(|date| {
        if date > latest {
            DeclaredDate::InFuture
        } else if holder.covers(date) {
            DeclaredDate::InPeriod
        } else {
            DeclaredDate::OutOfPeriod
        }
    });
    // O prazo se diz à parte; a confiança é perguntada num dia em que o certificado valia.
    let at = declared
        .filter(|_| declared_date == Some(DeclaredDate::InPeriod))
        .unwrap_or(clock.now)
        .max(holder.not_before)
        .min(holder.not_after);
    CertificateCheck {
        subject: holder.subject_name(),
        issuer: holder.issuer_name(),
        not_before: holder.not_before,
        not_after: holder.not_after,
        period: if clock.now > holder.not_after {
            Period::Expired
        } else if clock.now < holder.not_before {
            Period::NotYetValid
        } else {
            Period::Current
        },
        declared_date,
        trust: trust(signed, at, platform, clock),
    }
}

/// Se o Windows confia no certificado para algum dos usos que servem para assinar.
fn trust(signed: &Signed<'_>, at: Moment, platform: &impl Platform, clock: Clock) -> Trust {
    let holder = &signed.signer;
    let mut answer = Trust::NotForSigning;
    for usage in holder.signing_usages() {
        let request = ChainRequest {
            certificate: holder.raw,
            others: &signed.others,
            at,
            usage,
            deadline: clock.deadline,
        };
        let chain = match platform.chain(request) {
            Ok(chain) => chain,
            Err(error) => {
                log::warn!("a certificate chain could not be checked: {error}");
                return Trust::Unchecked;
            }
        };
        let found = match chain.status {
            ChainStatus::Trusted => return trust_of_links(holder, &chain),
            ChainStatus::Blocked => return Trust::Blocked,
            ChainStatus::WrongUsage => Trust::NotForSigning,
            ChainStatus::Unknown if holder.is_self_issued() => Trust::SelfSigned,
            ChainStatus::Unknown => Trust::UnknownIssuer,
            ChainStatus::Expired | ChainStatus::Broken => Trust::Rejected,
        };
        // Outro uso do mesmo certificado ainda pode servir; se nenhum servir, vale o defeito que
        // não é o do uso.
        if answer == Trust::NotForSigning {
            answer = found;
        }
    }
    answer
}

/// A cadeia em que o Windows confia ainda pode ter um elo que não prova nada. A raiz não conta:
/// a confiança nela não vem de quem a assinou.
fn trust_of_links(holder: &Certificate<'_>, chain: &Chain) -> Trust {
    let has_holder = chain.certificates.iter().any(|link| link == holder.raw);
    if !has_holder {
        return Trust::Unchecked;
    }
    let links: Result<Vec<_>, _> = chain.certificates.iter().map(|link| Certificate::read(link)).collect();
    let Ok(links) = links else {
        return Trust::Unchecked;
    };
    let has_one_root = links.iter().filter(|link| link.is_self_issued()).count() == 1;
    for link in links {
        if link.is_self_issued() && has_one_root {
            continue;
        }
        if link.signed_with.is_broken() || link.key().is_ok_and(Key::is_weak) {
            return Trust::WeakAlgorithm;
        }
    }
    Trust::Trusted
}
