//! Se as assinaturas digitais de um PDF conferem.
//!
//! São três perguntas, e as respostas não se misturam:
//!
//! 1. **O conteúdo** ([`Content`]): o que está no arquivo é o que foi assinado?
//! 2. **O certificado** ([`CertificateCheck`]): de quem ele é, quem o emitiu, se está no prazo e
//!    se chega a um emissor em que se confia.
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
//! só está confirmado quando [`Trust::is_confirmed`]: qualquer um faz um certificado com o nome
//! que quiser.
//!
//! Quem diz se o emissor merece confiança é o Windows, com as raízes dele. Só do emissor que ele
//! **não conhece** é que se confere, aqui mesmo (`chain`), se chega a uma das raízes brasileiras
//! que o app traz. O certificado que o Windows recusa, por revogado, defeito ou uso errado,
//! continua recusado.
//!
//! # O que não se confere
//!
//! A **revogação**: saber se o certificado foi cancelado antes da hora pede a rede, e o app não a
//! usa. O **carimbo de tempo**: a data é a que o arquivo declara. As **alterações permitidas** de
//! um documento assinado: qualquer acréscimo é dito, sem julgar se podia.
//!
//! # O arquivo é entrada hostil
//!
//! A leitura do CMS (`cms`) e do certificado (`certificate`) recusa toda forma que admita
//! duas interpretações, e o trabalho tem prazo.

mod algorithm;
mod anchors;
mod certificate;
mod chain;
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

use pdf_attachments::signatures::{Coverage, Seal, Signature};

pub use algorithm::{Curve, Digest, Scheme};
pub use anchors::Authority;
pub use certificate::Usage;
pub use moment::Moment;
pub use platform::{Chain, ChainRequest, ChainStatus, Message, Platform, Unavailable};

use algorithm::Key;
use anchors::{Anchors, BRAZILIAN};
use certificate::Certificate;
use cms::{Covered, Signed};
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
    /// O arquivo é o que foi assinado, inteiro, e o certificado é de confiança e está no prazo.
    Valid,
    /// Confere, e depois o documento recebeu acréscimos que outra assinatura diz abranger.
    LaterAdditions,
    /// O conteúdo assinado confere, mas o arquivo mudou depois.
    ChangedAfter,
    /// O conteúdo confere, mas não se confirma de quem é a assinatura.
    UnconfirmedSigner,
    /// O conteúdo confere, mas o certificado está ou estava fora do prazo.
    OutOfDate,
    /// O conteúdo confere, mas o certificado é um dos que o Windows recusa.
    RefusedSigner,
    /// O conteúdo não é o que foi assinado.
    Altered,
    /// A assinatura não bate com o conteúdo e o certificado que a acompanha.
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
            Self::RefusedSigner | Self::Altered | Self::Mismatched => Level::Bad,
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
    /// A assinatura não bate, e dela não se conclui nada. Com atributos assinados, ela não é do
    /// certificado que a acompanha; sem eles a conta é uma só, e tanto pode ser isso como o
    /// conteúdo ter mudado.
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
    /// O nome do titular, que só está confirmado se [`Trust::is_confirmed`].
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
    /// Se se confia nele para assinar, e quem confia.
    pub trust: Trust,
    /// A cadeia brasileira de que ele faz parte, se está confirmado e é de uma delas.
    pub authority: Option<Authority>,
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

/// Se se confia no certificado para assinar um documento.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Trust {
    /// O Windows confia.
    Trusted,
    /// O Windows não conhece quem o emitiu, e o app conhece: ele chega a uma das raízes
    /// brasileiras que vêm junto.
    Recognized,
    /// Nem o Windows nem o app conhecem quem o emitiu.
    UnknownIssuer,
    /// O próprio titular o emitiu.
    SelfSigned,
    /// Foi emitido para outra coisa, e não para assinar.
    NotForSigning,
    /// Ele, ou o de um emissor, foi assinado com um método antigo.
    WeakAlgorithm,
    /// O Windows o tem como revogado, ou a pessoa ou a empresa mandou recusá-lo.
    Blocked,
    /// Há um defeito no caminho até o emissor.
    Rejected,
    /// O Windows não respondeu.
    Unchecked,
}

impl Trust {
    /// Se o nome no certificado é mesmo o de quem assinou.
    #[must_use]
    pub const fn is_confirmed(self) -> bool {
        matches!(self, Self::Trusted | Self::Recognized)
    }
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
    let judge = Judge {
        platform,
        anchors: BRAZILIAN,
        clock,
    };
    check_by(bytes, signatures, judge)
}

/// Com que se confere: o sistema, as raízes que o app traz e o relógio.
#[derive(Debug)]
struct Judge<'a, P> {
    platform: &'a P,
    anchors: Anchors<'a>,
    clock: Clock,
}

impl<P> Clone for Judge<'_, P> {
    fn clone(&self) -> Self {
        *self
    }
}

impl<P> Copy for Judge<'_, P> {}

fn check_by(bytes: &[u8], signatures: &[Signature], judge: Judge<'_, impl Platform>) -> Vec<Check> {
    let mut found: Vec<Check> = Vec::with_capacity(signatures.len());
    // Da última para a primeira: o acréscimo só está abrangido se a assinatura seguinte vale.
    for signature in signatures.iter().rev() {
        let (content, certificate) = examine(bytes, signature, judge);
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

/// O que as assinaturas seguintes, `later`, garantem do que veio antes delas. Só serve a que chega
/// ao fim do arquivo, por si ou por outra depois dela: o acréscimo que ela mesma não abrange
/// também veio depois da anterior.
fn covered_by_later(later: &[Check]) -> Changes {
    let has = |wanted: fn(&Check) -> bool| later.iter().any(wanted);
    if has(|check| check.content == Content::Intact && matches!(check.changes, Changes::None | Changes::CoveredByLater))
    {
        Changes::CoveredByLater
    } else if has(|check| {
        matches!(check.content, Content::Intact | Content::Unchecked(_))
            && matches!(
                check.changes,
                Changes::None | Changes::CoveredByLater | Changes::CoveredByUnchecked
            )
    }) {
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
    if certificate.trust == Trust::Blocked {
        Verdict::RefusedSigner
    } else if changes == Changes::Inside {
        Verdict::Unchecked
    } else if changes == Changes::Uncovered {
        Verdict::ChangedAfter
    } else if !certificate.trust.is_confirmed() {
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
    judge: Judge<'_, impl Platform>,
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
    let content = match compare(&seal.signed(bytes), &signed, judge.platform, judge.clock.deadline) {
        Ok(content) => content,
        Err(reason) => return (Content::Unchecked(reason), None),
    };
    // Sem a prova de que a assinatura é da chave dele, o certificado é só um arquivo ao lado.
    let certificate = (content != Content::Mismatched).then(|| {
        let declared = signature.signed_at.map(|date| Moment(date.unix_seconds()));
        examine_certificate(&signed, declared, judge)
    });
    (content, certificate)
}

/// Refaz as duas contas: a do resumo de `content`, os trechos assinados, e a da assinatura.
fn compare(
    content: &[&[u8]],
    signed: &Signed<'_>,
    platform: &impl Platform,
    deadline: Instant,
) -> Result<Content, Reason> {
    if !signed.covered.fits(content) {
        return Err(Reason::Malformed);
    }
    let key = signed.signer.key()?;
    let scheme = Scheme::of(signed.algorithm, signed.digest, key)?;
    let signature = scheme.plain_signature(signed.signature, key)?;
    let digest = signed.digest.compute(content, deadline)?;
    let (message, declared_digest) = match &signed.covered {
        Covered::Attributes {
            message,
            declared_digest,
        } => (Message::Whole(message), *declared_digest),
        // O resumo que se assinou é o do próprio conteúdo: não há outro com que compará-lo.
        Covered::Content => (Message::Digest(&digest), &digest[..]),
    };
    if !platform.verifies(scheme, signed.signer.key.raw, message, &signature)? {
        return Ok(Content::Mismatched);
    }
    Ok(if digest == declared_digest {
        Content::Intact
    } else {
        Content::Altered
    })
}

fn examine_certificate(
    signed: &Signed<'_>,
    declared: Option<Moment>,
    judge: Judge<'_, impl Platform>,
) -> CertificateCheck {
    let clock = judge.clock;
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
    // O certificado em vigor tem de chegar à raiz hoje: a data declarada é escolha de quem
    // assinou, e traria de volta um emissor que já venceu. Do que está fora do prazo, que se diz
    // à parte, a pergunta é por um dia em que ele valia.
    let at = declared
        .filter(|_| declared_date == Some(DeclaredDate::InPeriod) && !holder.covers(clock.now))
        .unwrap_or(clock.now)
        .max(holder.not_before)
        .min(holder.not_after);
    let Answer { trust, authority } = Inquiry { signed, at, judge }.answer();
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
        trust,
        authority,
    }
}

/// O que se conclui da confiança num certificado.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Answer {
    trust: Trust,
    authority: Option<Authority>,
}

impl From<Trust> for Answer {
    fn from(trust: Trust) -> Self {
        Self { trust, authority: None }
    }
}

/// A pergunta sobre o certificado de uma assinatura: se algum dos usos dele que servem para
/// assinar chega a uma raiz.
struct Inquiry<'a, P> {
    signed: &'a Signed<'a>,
    /// O dia em que a cadeia tem de valer.
    at: Moment,
    judge: Judge<'a, P>,
}

/// Quem monta a cadeia, e as raízes que ele aceita.
#[derive(Debug, Clone, Copy)]
enum Roots<'a> {
    /// O sistema, com as dele.
    System,
    /// O app, com as que traz.
    Ours(Anchors<'a>),
}

impl<P: Platform> Inquiry<'_, P> {
    /// O Windows responde primeiro, com as raízes dele. As do app só entram onde ele diz que não
    /// conhece o emissor, e assim nunca desfazem uma recusa.
    fn answer(&self) -> Answer {
        let usages = self.signed.signer.signing_usages();
        let (answer, unknown) = self.ask(&usages, Roots::System);
        if answer.trust != Trust::UnknownIssuer {
            return answer;
        }
        self.ask(&unknown, Roots::Ours(self.judge.anchors)).0
    }

    /// Pergunta por um uso de cada vez, até um servir. Devolve também os usos em que não se
    /// conhece o emissor.
    fn ask(&self, usages: &[Usage], roots: Roots<'_>) -> (Answer, Vec<Usage>) {
        let mut worst = Trust::NotForSigning;
        let mut unknown = Vec::new();
        for &usage in usages {
            let answer = self.ask_one(usage, roots);
            match answer.trust {
                // Outro uso do mesmo certificado ainda pode servir.
                Trust::NotForSigning => {}
                Trust::UnknownIssuer => {
                    unknown.push(usage);
                    if worst == Trust::NotForSigning {
                        worst = Trust::UnknownIssuer;
                    }
                }
                Trust::SelfSigned | Trust::Rejected => worst = answer.trust,
                Trust::Trusted | Trust::Recognized | Trust::WeakAlgorithm | Trust::Blocked | Trust::Unchecked => {
                    return (answer, unknown);
                }
            }
        }
        (worst.into(), unknown)
    }

    fn ask_one(&self, usage: Usage, roots: Roots<'_>) -> Answer {
        let holder = &self.signed.signer;
        let Judge { platform, anchors, .. } = self.judge;
        let mut others = self.signed.others.clone();
        if matches!(roots, Roots::System) {
            // O Windows pode ter ordem de recusar um dos que o app traz, e o arquivo nem sempre os
            // tem. Vê-los não o faz confiar neles.
            others.extend(anchors.helpers);
            others.extend(anchors.roots.iter().map(|&(root, _)| root));
        }
        let request = ChainRequest {
            certificate: holder.raw,
            others: &others,
            at: self.at,
            usage,
            deadline: self.judge.clock.deadline,
        };
        let chain = match roots {
            Roots::System => platform.chain(request),
            Roots::Ours(anchors) => chain::to_anchors(request, anchors, platform),
        };
        let chain = match chain {
            Ok(chain) => chain,
            Err(error) => {
                log::warn!("a certificate chain could not be checked: {error}");
                return Trust::Unchecked.into();
            }
        };
        match chain.status {
            ChainStatus::Trusted => return self.answer_of_links(&chain, roots),
            ChainStatus::Blocked => Trust::Blocked,
            ChainStatus::WrongUsage => Trust::NotForSigning,
            ChainStatus::Unknown if holder.is_self_issued() => Trust::SelfSigned,
            ChainStatus::Unknown => Trust::UnknownIssuer,
            ChainStatus::Expired | ChainStatus::Broken => Trust::Rejected,
        }
        .into()
    }

    /// A cadeia em que se confia ainda pode ter um elo que não prova nada.
    fn answer_of_links(&self, chain: &Chain, roots: Roots<'_>) -> Answer {
        let links: Result<Vec<_>, _> = chain.certificates.iter().map(|link| Certificate::read(link)).collect();
        let Ok(links) = links else {
            return Trust::Unchecked.into();
        };
        if !links.iter().any(|link| link.raw == self.signed.signer.raw) {
            return Trust::Unchecked.into();
        }
        if !links.iter().all(|link| link.covers(self.at)) {
            return Trust::Rejected.into();
        }
        let has_one_root = links.iter().filter(|link| link.is_self_issued()).count() == 1;
        let is_weak = |link: &Certificate<'_>| {
            // A confiança na raiz não vem de quem a assinou.
            let is_root = link.is_self_issued() && has_one_root;
            !is_root && (link.signed_with.is_broken() || link.key().is_ok_and(Key::is_weak))
        };
        if links.iter().any(is_weak) {
            return Trust::WeakAlgorithm.into();
        }
        let authority = links.iter().find_map(|link| self.judge.anchors.authority_of(link.raw));
        let trust = match (roots, authority) {
            (Roots::System, _) => Trust::Trusted,
            (Roots::Ours(_), Some(_)) => Trust::Recognized,
            // A cadeia devia chegar a uma das raízes do app, e ela não está lá.
            (Roots::Ours(_), None) => Trust::Unchecked,
        };
        Answer { trust, authority }
    }
}
