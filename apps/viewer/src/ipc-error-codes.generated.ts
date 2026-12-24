// Gerado por `error::tests::generated_ts_matches_the_enum` (src-tauri/src/error.rs).
// Não edite: rode `REGENERATE=1 cargo test -p pdf-viewer generated_ts` após mudar o enum.

export type IpcErrorCode =
  | "unknown_document"
  | "unknown_attachment"
  | "file_not_found"
  | "access_denied"
  | "io"
  | "not_a_pdf"
  | "document_too_large"
  | "password_required"
  | "wrong_password"
  | "unsupported_encryption"
  | "malformed_pdf"
  | "attachment_too_large"
  | "attachment_undecodable"
  | "unsupported_document"
  | "protected_document"
  | "malformed_document"
  | "blocked_executable"
  | "confirmation_required"
  | "download_mark_failed"
  | "unsupported_link"
  | "not_on_disk"
  | "unknown_recent"
  | "internal";
