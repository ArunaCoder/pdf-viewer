//! O comando que lista as assinaturas digitais do documento, e a forma do fio delas.

use pdf_attachments::signatures::{self, Coverage, Signature, SignatureKind};
use serde::Serialize;
use tauri::{AppHandle, Runtime};

use super::{blocking, state_of};
use crate::documents::DocumentId;
use crate::error::IpcError;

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

/// As assinaturas do documento como ele está gravado, da mais antiga para a mais nova.
/// `password` é a senha que a pessoa já deu ao pdf.js, como em `list_attachments`.
#[tauri::command]
pub async fn list_signatures<R: Runtime>(
    document_id: DocumentId,
    password: Option<String>,
    app: AppHandle<R>,
) -> Result<Vec<SignatureDto>, IpcError> {
    blocking(move || {
        let document = state_of(&app).documents.get(document_id)?;
        let found = signatures::read(&document.bytes, password.as_deref())?;
        Ok(found.into_iter().map(SignatureDto::from).collect())
    })
    .await
}

#[cfg(test)]
mod tests {
    use std::error::Error;

    use pdf_attachments::date::PdfDate;
    use pdf_attachments::signatures::{Coverage, Signature, SignatureKind};
    use serde_json::{Value, json};

    use super::{CoverageDto, SignatureDto};

    #[test]
    fn signature_wire_form() -> Result<(), Box<dyn Error>> {
        let signature = Signature {
            kind: SignatureKind::Signature,
            signer: Some("Ana Lima".to_owned()),
            signed_at: PdfDate::parse("D:20260302101500-03'00'"),
            reason: Some("Aprovo".to_owned()),
            location: None,
            coverage: Coverage::ChangedAfter,
        };
        let expected: Value = serde_json::from_str(
            r#"{"kind":"signature","signer":"Ana Lima","signedAt":"2026-03-02T10:15:00-03:00",
                "reason":"Aprovo","location":null,"coverage":"changed_after"}"#,
        )?;
        assert_eq!(serde_json::to_value(SignatureDto::from(signature))?, expected);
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
}
