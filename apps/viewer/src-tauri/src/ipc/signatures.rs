//! Os comandos que listam e conferem as assinaturas digitais do documento, e a forma do fio
//! delas.

use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use pdf_attachments::signatures::{self, Coverage, Signature, SignatureKind, Signatures};
use serde::Serialize;
use signature_check::{
    Authority, CertificateCheck, Changes, Check, Clock, Content, DeclaredDate, Level, Moment, Period, Reason, Trust,
    Verdict,
};
use tauri::{AppHandle, Runtime};

use super::{blocking, state_of};
use crate::documents::DocumentId;
use crate::error::IpcError;

/// Quanto se espera por uma conferência. O que faltar sai como "não foi possível conferir".
const PATIENCE: Duration = Duration::from_secs(20);

/// As assinaturas do documento, da mais antiga para a mais nova.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SignatureListing {
    pub signatures: Vec<SignatureDto>,
    /// Se pode haver outras, que não se conseguiu ler.
    pub incomplete: bool,
}

impl From<Signatures> for SignatureListing {
    fn from(signatures: Signatures) -> Self {
        Self {
            signatures: signatures.found.into_iter().map(SignatureDto::from).collect(),
            incomplete: signatures.is_incomplete,
        }
    }
}

/// Uma assinatura, com o que o arquivo declara dela e o que o núcleo conferiu da cobertura.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SignatureDto {
    pub kind: SignatureKindDto,
    pub signer: Option<String>,
    /// ISO 8601, com o fuso quando o PDF o declara.
    pub signed_at: Option<String>,
    pub reason: Option<String>,
    pub location: Option<String>,
    pub coverage: CoverageDto,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SignatureKindDto {
    Signature,
    Timestamp,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CoverageDto {
    WholeDocument,
    BeforeLaterSignature,
    ChangedAfter,
    Incomplete,
}

impl From<Signature> for SignatureDto {
    fn from(signature: Signature) -> Self {
        Self {
            kind: match signature.kind {
                SignatureKind::Signature => SignatureKindDto::Signature,
                SignatureKind::Timestamp => SignatureKindDto::Timestamp,
            },
            signer: signature.signer,
            signed_at: signature.signed_at.map(|date| date.to_iso8601()),
            reason: signature.reason,
            location: signature.location,
            coverage: match signature.coverage {
                Coverage::WholeDocument => CoverageDto::WholeDocument,
                Coverage::BeforeLaterSignature => CoverageDto::BeforeLaterSignature,
                Coverage::ChangedAfter => CoverageDto::ChangedAfter,
                Coverage::Incomplete => CoverageDto::Incomplete,
            },
        }
    }
}

/// As assinaturas do documento como ele está gravado.
/// `password` é a senha que a pessoa já deu ao pdf.js, como em `list_attachments`.
#[tauri::command]
pub async fn list_signatures<R: Runtime>(
    document_id: DocumentId,
    password: Option<String>,
    app: AppHandle<R>,
) -> Result<SignatureListing, IpcError> {
    blocking(move || {
        let document = state_of(&app).documents.get(document_id)?;
        Ok(signatures::read(&document.bytes, password.as_deref())?.into())
    })
    .await
}

/// As assinaturas do documento e o que se apurou de cada uma, lidas juntas do mesmo arquivo.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifiedListing {
    pub signatures: Vec<VerifiedSignature>,
    /// Se pode haver outras, que não se conseguiu ler.
    pub incomplete: bool,
}

/// Uma assinatura conferida.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifiedSignature {
    #[serde(flatten)]
    pub signature: SignatureDto,
    pub check: CheckDto,
}

/// O que se apurou de uma assinatura: o resumo e as três respostas, cada uma à parte.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckDto {
    pub verdict: VerdictDto,
    pub level: LevelDto,
    pub content: ContentDto,
    /// Por que não deu para conferir, quando não deu.
    pub reason: Option<ReasonDto>,
    pub changes: ChangesDto,
    pub certificate: Option<CertificateDto>,
}

/// O certificado de quem assinou, com as datas em ISO 8601.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CertificateDto {
    pub subject: Option<String>,
    pub issuer: Option<String>,
    pub not_before: String,
    pub not_after: String,
    pub period: PeriodDto,
    pub declared_date: Option<DeclaredDateDto>,
    pub trust: TrustDto,
    /// A cadeia brasileira de que ele faz parte, se está confirmado e é de uma delas.
    pub authority: Option<AuthorityDto>,
}

/// A forma do fio de um enum do núcleo: os mesmos nomes, em `snake_case`.
macro_rules! wire_enum {
    ($dto:ident from $core:ident { $($variant:ident),+ $(,)? }) => {
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
        #[serde(rename_all = "snake_case")]
        pub enum $dto {
            $($variant),+
        }

        impl From<$core> for $dto {
            fn from(value: $core) -> Self {
                match value {
                    $($core::$variant => Self::$variant),+
                }
            }
        }
    };
}

wire_enum!(VerdictDto from Verdict {
    Valid,
    LaterAdditions,
    ChangedAfter,
    UnconfirmedSigner,
    OutOfDate,
    RefusedSigner,
    Altered,
    Mismatched,
    Unchecked,
});
wire_enum!(LevelDto from Level { Good, Caution, Bad, Unknown });
wire_enum!(ReasonDto from Reason {
    OtherFormat,
    UnsoundRange,
    Malformed,
    NoCertificate,
    WeakAlgorithm,
    UnsupportedAlgorithm,
    TimedOut,
    Unavailable,
});
wire_enum!(ChangesDto from Changes {
    None,
    CoveredByLater,
    CoveredByUnchecked,
    Uncovered,
    Inside,
});
wire_enum!(PeriodDto from Period { Current, Expired, NotYetValid });
wire_enum!(DeclaredDateDto from DeclaredDate { InPeriod, OutOfPeriod, InFuture });
wire_enum!(TrustDto from Trust {
    Trusted,
    Recognized,
    UnknownIssuer,
    SelfSigned,
    NotForSigning,
    WeakAlgorithm,
    Blocked,
    Rejected,
    Unchecked,
});

wire_enum!(AuthorityDto from Authority { IcpBrasil, GovBr });

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ContentDto {
    Intact,
    Altered,
    Mismatched,
    Unchecked,
}

impl From<Check> for CheckDto {
    fn from(check: Check) -> Self {
        let (content, reason) = match check.content {
            Content::Intact => (ContentDto::Intact, None),
            Content::Altered => (ContentDto::Altered, None),
            Content::Mismatched => (ContentDto::Mismatched, None),
            Content::Unchecked(reason) => (ContentDto::Unchecked, Some(reason.into())),
        };
        Self {
            verdict: check.verdict.into(),
            level: check.verdict.level().into(),
            content,
            reason,
            changes: check.changes.into(),
            certificate: check.certificate.map(CertificateDto::from),
        }
    }
}

impl From<CertificateCheck> for CertificateDto {
    fn from(certificate: CertificateCheck) -> Self {
        Self {
            subject: certificate.subject,
            issuer: certificate.issuer,
            not_before: certificate.not_before.to_string(),
            not_after: certificate.not_after.to_string(),
            period: certificate.period.into(),
            declared_date: certificate.declared_date.map(DeclaredDateDto::from),
            trust: certificate.trust.into(),
            authority: certificate.authority.map(AuthorityDto::from),
        }
    }
}

/// Confere as assinaturas do documento como ele está gravado: o conteúdo, o certificado e o que
/// veio depois. Nada disso usa a rede, e por isso a revogação não se confere.
///
/// O arquivo é lido de novo em vez de o webview dizer o que conferir: a lista e as respostas são
/// do mesmo arquivo.
#[tauri::command]
pub async fn verify_signatures<R: Runtime>(
    document_id: DocumentId,
    password: Option<String>,
    app: AppHandle<R>,
) -> Result<VerifiedListing, IpcError> {
    blocking(move || {
        let clock = Clock {
            now: now(),
            deadline: Instant::now() + PATIENCE,
        };
        let document = state_of(&app).documents.get(document_id)?;
        let listing = signatures::read(&document.bytes, password.as_deref())?;
        let checks = signature_check::check(&document.bytes, &listing.found, clock);
        log::info!(
            "checked {} signature(s): {:?}",
            checks.len(),
            checks
                .iter()
                .map(|check| (check.verdict, check.content))
                .collect::<Vec<_>>()
        );
        Ok(VerifiedListing::of(listing, checks))
    })
    .await
}

impl VerifiedListing {
    fn of(listing: Signatures, checks: Vec<Check>) -> Self {
        Self {
            signatures: listing
                .found
                .into_iter()
                .zip(checks)
                .map(|(signature, check)| VerifiedSignature {
                    signature: signature.into(),
                    check: check.into(),
                })
                .collect(),
            incomplete: listing.is_incomplete,
        }
    }
}

/// Agora, pelo relógio do computador.
fn now() -> Moment {
    let seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs());
    Moment(i64::try_from(seconds).unwrap_or(i64::MAX))
}

#[cfg(test)]
mod tests {
    use std::error::Error;

    use pdf_attachments::date::PdfDate;
    use pdf_attachments::signatures::{Coverage, Seal, Signature, SignatureKind, Signatures};
    use serde_json::{Value, json};

    use signature_check::{
        Authority, CertificateCheck, Changes, Check, Content, DeclaredDate, Moment, Period, Reason, Trust, Verdict,
    };

    use super::{CertificateDto, CheckDto, CoverageDto, SignatureListing, VerifiedListing};

    fn signature() -> Signature {
        Signature {
            kind: SignatureKind::Signature,
            signer: Some("Ana Lima".to_owned()),
            signed_at: PdfDate::parse("D:20260302101500-03'00'"),
            reason: Some("Aprovo".to_owned()),
            location: None,
            coverage: Coverage::ChangedAfter,
            seal: Seal::OtherFormat,
        }
    }

    #[test]
    fn signature_wire_form() -> Result<(), Box<dyn Error>> {
        let expected: Value = serde_json::from_str(
            r#"{"signatures":[{"kind":"signature","signer":"Ana Lima","signedAt":"2026-03-02T10:15:00-03:00",
                "reason":"Aprovo","location":null,"coverage":"changed_after"}],"incomplete":true}"#,
        )?;
        let listing = SignatureListing::from(Signatures {
            found: vec![signature()],
            is_incomplete: true,
        });
        assert_eq!(serde_json::to_value(listing)?, expected);
        let coverages = [
            CoverageDto::WholeDocument,
            CoverageDto::BeforeLaterSignature,
            CoverageDto::Incomplete,
        ];
        assert_eq!(
            serde_json::to_value(coverages)?,
            json!(["whole_document", "before_later_signature", "incomplete"])
        );
        Ok(())
    }

    #[test]
    fn check_wire_form() -> Result<(), Box<dyn Error>> {
        let certificate = CertificateCheck {
            subject: Some("Ana Lima".to_owned()),
            issuer: None,
            not_before: Moment(1_735_689_600),
            not_after: Moment(2_051_222_400),
            period: Period::NotYetValid,
            declared_date: Some(DeclaredDate::InFuture),
            trust: Trust::UnknownIssuer,
            authority: None,
        };
        let check = Check {
            verdict: Verdict::UnconfirmedSigner,
            content: Content::Intact,
            certificate: Some(certificate.clone()),
            changes: Changes::CoveredByLater,
        };
        let listing = Signatures {
            found: vec![signature()],
            is_incomplete: false,
        };
        let expected: Value = serde_json::from_str(
            r#"{"signatures":[{"kind":"signature","signer":"Ana Lima","signedAt":"2026-03-02T10:15:00-03:00",
                "reason":"Aprovo","location":null,"coverage":"changed_after",
                "check":{"verdict":"unconfirmed_signer","level":"caution","content":"intact","reason":null,
                "changes":"covered_by_later","certificate":{"subject":"Ana Lima","issuer":null,
                "notBefore":"2025-01-01T00:00:00Z","notAfter":"2035-01-01T00:00:00Z",
                "period":"not_yet_valid","declaredDate":"in_future","trust":"unknown_issuer","authority":null}}}],
                "incomplete":false}"#,
        )?;
        assert_eq!(
            serde_json::to_value(VerifiedListing::of(listing, vec![check]))?,
            expected
        );

        for (authority, name) in [(Authority::IcpBrasil, "icp_brasil"), (Authority::GovBr, "gov_br")] {
            let recognized = serde_json::to_value(CertificateDto::from(CertificateCheck {
                trust: Trust::Recognized,
                authority: Some(authority),
                ..certificate.clone()
            }))?;
            assert_eq!(
                (&recognized["trust"], &recognized["authority"]),
                (&json!("recognized"), &json!(name))
            );
        }

        let unchecked = CheckDto::from(Check {
            verdict: Verdict::Unchecked,
            content: Content::Unchecked(Reason::WeakAlgorithm),
            certificate: None,
            changes: Changes::None,
        });
        assert_eq!(
            serde_json::to_value(unchecked)?,
            json!({"verdict":"unchecked","level":"unknown","content":"unchecked",
                "reason":"weak_algorithm","changes":"none","certificate":null})
        );
        Ok(())
    }
}
