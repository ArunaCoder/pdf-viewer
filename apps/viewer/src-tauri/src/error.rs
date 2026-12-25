//! O erro serializável da fronteira IPC — código estável e mensagem de diagnóstico.
//!
//! Todo comando que pode falhar devolve `Result<T, IpcError>`, e o erro chega ao webview
//! como `{ code, message }`. O `code` é um enum fechado, em `snake_case`, e é o contrato:
//! o webview escolhe o texto em português pelo código, nunca pela mensagem, que é
//! diagnóstico em inglês e vai para o log.
//!
//! # O lado TS é gerado daqui
//!
//! O union `IpcErrorCode` de `apps/viewer/src/ipc-error-codes.generated.ts` não é espelhado
//! à mão: o teste `tests::generated_ts_matches_the_enum` o renderiza com o próprio serde e
//! falha enquanto o arquivo do repositório divergir — e, com `REGENERATE=1`, o reescreve.
//! Variante nova entra no enum e o `tsc` acusa no webview o `switch` que não a trata.

use std::error::Error;
use std::io;
use std::path::Path;

use office_preview::PreviewError;
use pdf_attachments::{ExtractError, OpenError};
use serde::Serialize;

use crate::fs_ops::OriginalSetAside;

/// O código estável de uma falha, que o webview traduz.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(strum::EnumIter))]
pub enum IpcErrorCode {
    /// O documento não está (mais) aberto.
    UnknownDocument,
    /// O anexo não é do documento.
    UnknownAttachment,
    /// O arquivo não existe mais onde estava.
    FileNotFound,
    /// A unidade ou a rede onde o arquivo mora está fora do ar.
    LocationUnavailable,
    /// O sistema recusou o acesso ao arquivo.
    AccessDenied,
    /// Outro programa está com o arquivo preso.
    FileInUse,
    /// Não há espaço livre para gravar.
    DiskFull,
    /// O disco ou a pasta não aceita gravação.
    ReadOnlyLocation,
    /// O caminho é de uma pasta, não de um arquivo.
    IsAFolder,
    /// Outra falha de leitura ou escrita em disco.
    Io,
    /// O arquivo não é um PDF.
    NotAPdf,
    /// O PDF passa do tamanho que o visualizador carrega na memória.
    DocumentTooLarge,
    /// O PDF cabe sozinho, mas não ao lado do que já está aberto.
    TooMuchOpen,
    /// O PDF pede senha para ler os anexos.
    PasswordRequired,
    /// A senha não abre o PDF.
    WrongPassword,
    /// O PDF usa uma proteção que o leitor de anexos não desfaz, nem com a senha.
    UnsupportedEncryption,
    /// O PDF não pôde ser interpretado para a leitura dos anexos.
    MalformedPdf,
    /// O anexo passa do tamanho que a operação aceita.
    AttachmentTooLarge,
    /// A busca nos anexos já extraiu tudo o que uma só pode.
    SearchBudgetSpent,
    /// O conteúdo do anexo não pôde ser decodificado.
    AttachmentUndecodable,
    /// O conteúdo do anexo não é um documento que a prévia lê (`.docx`, `.odt`).
    UnsupportedDocument,
    /// O documento anexado é cifrado com senha, ou está no formato binário antigo.
    ProtectedDocument,
    /// A estrutura do documento anexado está danificada.
    MalformedDocument,
    /// O anexo é executável, e o app não o entrega ao sistema para abrir.
    BlockedExecutable,
    /// O anexo é de um tipo que só se abre depois de o usuário confirmar, e o pedido veio
    /// sem a confirmação.
    ConfirmationRequired,
    /// O arquivo não pôde ser marcado como vindo da internet, e sem a marca não se abre.
    DownloadMarkFailed,
    /// O link não é de um esquema que o app abre fora dele.
    UnsupportedLink,
    /// A operação pede um documento que está em disco, e este veio de um anexo.
    NotOnDisk,
    /// O arquivo mudou no disco depois de aberto, e gravar por cima perderia essa mudança.
    FileChanged,
    /// O arquivo é somente leitura.
    ReadOnlyFile,
    /// A troca do arquivo parou no meio, e o original ficou ao lado, com outro nome.
    OriginalSetAside,
    /// O conteúdo a gravar não é um acréscimo ao documento que foi aberto.
    EditMismatch,
    /// O arquivo escolhido não é uma imagem que o app põe na página.
    UnsupportedImage,
    /// A imagem passa do tamanho que o app põe na página.
    ImageTooLarge,
    /// O arquivo novo tomaria o lugar de um de onde ele saiu, ou de um que está aberto.
    OverwritesSource,
    /// O app já não lembra onde gravou este arquivo.
    UnknownPlace,
    /// O item da lista de recentes não existe mais.
    UnknownRecent,
    /// Não deu para saber se há versão nova.
    UpdateCheckFailed,
    /// A versão nova não foi baixada, ou o que veio não confere.
    UpdateDownloadFailed,
    /// O instalador da versão nova não começou.
    UpdateInstallFailed,
    /// Falha interna do app — trava envenenada, tarefa que não terminou.
    Internal,
}

/// A falha de um comando, como o webview a recebe.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, thiserror::Error)]
#[error("{code:?}: {message}")]
pub struct IpcError {
    /// O que o webview usa para decidir.
    pub code: IpcErrorCode,
    /// Diagnóstico em inglês, para o log.
    pub message: String,
}

impl IpcError {
    /// Uma falha de código `code`.
    pub fn new(code: IpcErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    /// Uma falha interna.
    pub fn internal(message: impl Into<String>) -> Self {
        Self::new(IpcErrorCode::Internal, message)
    }

    /// A falha de I/O sobre `what`, com o código da forma de falha que o usuário pode
    /// resolver (arquivo sumido, em uso, disco cheio) separado do resto.
    pub fn io(what: &str, error: &io::Error) -> Self {
        Self::new(io_code(error), format!("{what}: {error}"))
    }

    /// A falha de I/O ao ler o arquivo `path`, que o próprio caminho ajuda a explicar: a
    /// pasta solta na janela, e o arquivo cuja unidade inteira está fora do ar.
    pub fn reading(path: &Path, error: &io::Error) -> Self {
        let code = match io_code(error) {
            // O Windows recusa abrir uma pasta com "acesso negado".
            _ if path.is_dir() => IpcErrorCode::IsAFolder,
            IpcErrorCode::FileNotFound if !volume_answers(path) => IpcErrorCode::LocationUnavailable,
            code => code,
        };
        // O caminho não vai para o log, que uma pessoa pode mandar a quem lhe presta suporte.
        Self::new(code, format!("reading a file: {error}"))
    }
}

fn io_code(error: &io::Error) -> IpcErrorCode {
    if error
        .get_ref()
        .is_some_and(<dyn Error + Send + Sync>::is::<OriginalSetAside>)
    {
        return IpcErrorCode::OriginalSetAside;
    }
    let from_windows = if cfg!(windows) {
        error.raw_os_error().and_then(windows_code)
    } else {
        None
    };
    from_windows.unwrap_or_else(|| kind_code(error.kind()))
}

const fn kind_code(kind: io::ErrorKind) -> IpcErrorCode {
    match kind {
        io::ErrorKind::NotFound => IpcErrorCode::FileNotFound,
        io::ErrorKind::PermissionDenied => IpcErrorCode::AccessDenied,
        io::ErrorKind::ResourceBusy => IpcErrorCode::FileInUse,
        io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded => IpcErrorCode::DiskFull,
        io::ErrorKind::ReadOnlyFilesystem => IpcErrorCode::ReadOnlyLocation,
        io::ErrorKind::IsADirectory => IpcErrorCode::IsAFolder,
        io::ErrorKind::HostUnreachable
        | io::ErrorKind::NetworkUnreachable
        | io::ErrorKind::NetworkDown
        | io::ErrorKind::TimedOut => IpcErrorCode::LocationUnavailable,
        _ => IpcErrorCode::Io,
    }
}

/// Os códigos do Windows que a `std` não separa: ou caem em "outro", ou — os de rede e de
/// unidade — viram "não encontrado", que diria ao usuário que o arquivo sumiu.
const fn windows_code(raw: i32) -> Option<IpcErrorCode> {
    match raw {
        // ERROR_SHARING_VIOLATION, ERROR_LOCK_VIOLATION, ERROR_CLOUD_FILE_IN_USE.
        32 | 33 | 391 => Some(IpcErrorCode::FileInUse),
        // ERROR_INVALID_DRIVE, ERROR_NOT_READY, ERROR_DEVICE_NOT_CONNECTED.
        15 | 21 | 1167
        // ERROR_REM_NOT_LIST, ERROR_BAD_NETPATH, ERROR_NETWORK_BUSY, ERROR_DEV_NOT_EXIST,
        // ERROR_UNEXP_NET_ERR, ERROR_NETNAME_DELETED, ERROR_BAD_NET_NAME.
        | 51 | 53 | 54 | 55 | 59 | 64 | 67
        // ERROR_CONNECTION_UNAVAIL, ERROR_NO_NET_OR_BAD_PATH, ERROR_NO_NETWORK.
        | 1201 | 1203 | 1222
        // O arquivo do OneDrive que ainda não foi baixado: ERROR_CLOUD_FILE_
        // PROVIDER_NOT_RUNNING, NETWORK_UNAVAILABLE, PROVIDER_TERMINATED, REQUEST_TIMEOUT.
        | 362 | 388 | 404 | 426 => Some(IpcErrorCode::LocationUnavailable),
        _ => None,
    }
}

/// Se a raiz de `path` — a unidade `E:\`, o compartilhamento `\\servidor\pasta\` —
/// responde. Sem ela, "não encontrado" não diz nada sobre o arquivo.
fn volume_answers(path: &Path) -> bool {
    path.ancestors()
        .last()
        .is_none_or(|root| root.as_os_str().is_empty() || root.exists())
}

impl From<OpenError> for IpcError {
    fn from(error: OpenError) -> Self {
        let code = match error {
            OpenError::PasswordRequired => IpcErrorCode::PasswordRequired,
            OpenError::WrongPassword => IpcErrorCode::WrongPassword,
            OpenError::UnsupportedEncryption => IpcErrorCode::UnsupportedEncryption,
            OpenError::Malformed
            | OpenError::MissingCatalog
            | OpenError::TooCostly
            | OpenError::UnreadableSignatures => IpcErrorCode::MalformedPdf,
        };
        Self::new(code, error.to_string())
    }
}

impl From<ExtractError> for IpcError {
    fn from(error: ExtractError) -> Self {
        let code = match error {
            ExtractError::UnknownAttachment(_) => IpcErrorCode::UnknownAttachment,
            ExtractError::TooLarge { .. } => IpcErrorCode::AttachmentTooLarge,
            ExtractError::Decode(_) => IpcErrorCode::AttachmentUndecodable,
        };
        Self::new(code, error.to_string())
    }
}

impl From<PreviewError> for IpcError {
    fn from(error: PreviewError) -> Self {
        let code = match error {
            PreviewError::NotADocument => IpcErrorCode::UnsupportedDocument,
            PreviewError::Encrypted => IpcErrorCode::ProtectedDocument,
            PreviewError::TooLarge { .. } => IpcErrorCode::AttachmentTooLarge,
            PreviewError::Archive(_) | PreviewError::Xml { .. } => IpcErrorCode::MalformedDocument,
        };
        Self::new(code, error.to_string())
    }
}

#[cfg(test)]
mod tests {
    use std::error::Error;
    use std::fmt::Write as _;
    use std::path::Path;
    use std::{fs, io};

    use strum::IntoEnumIterator as _;

    use super::{IpcError, IpcErrorCode, windows_code};

    type TestResult = Result<(), Box<dyn Error>>;

    const GENERATED: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../src/ipc-error-codes.generated.ts");

    fn render() -> Result<String, Box<dyn Error>> {
        let mut out = String::from(
            "// Gerado por `error::tests::generated_ts_matches_the_enum` (src-tauri/src/error.rs).\n\
             // Não edite: rode `REGENERATE=1 cargo test -p pdf-viewer generated_ts` após mudar o enum.\n\n\
             export type IpcErrorCode =\n",
        );
        // A forma que o Biome dá ao union: o `;` no fim da última variante.
        let codes = IpcErrorCode::iter()
            .map(|code| serde_json::to_string(&code))
            .collect::<Result<Vec<_>, _>>()?;
        let last = codes.len().saturating_sub(1);
        for (position, code) in codes.iter().enumerate() {
            let end = if position == last { ";" } else { "" };
            writeln!(out, "  | {code}{end}")?;
        }
        Ok(out)
    }

    #[test]
    fn generated_ts_matches_the_enum() -> TestResult {
        let expected = render()?;
        let path = Path::new(GENERATED);
        if std::env::var_os("REGENERATE").is_some() {
            fs::write(path, &expected)?;
        }
        let actual = fs::read_to_string(path)?.replace("\r\n", "\n");
        assert_eq!(
            actual, expected,
            "o union do webview divergiu do enum: rode com REGENERATE=1"
        );
        Ok(())
    }

    #[test]
    fn the_error_reaches_the_webview_as_code_and_message() -> TestResult {
        let error = IpcError::new(IpcErrorCode::PasswordRequired, "needs a password");
        let expected: serde_json::Value =
            serde_json::from_str(r#"{"code":"password_required","message":"needs a password"}"#)?;
        assert_eq!(serde_json::to_value(&error)?, expected);
        Ok(())
    }

    #[test]
    fn io_errors_separate_what_the_user_can_fix() {
        let code = |kind| IpcError::io("reading x", &io::Error::from(kind)).code;
        assert_eq!(code(io::ErrorKind::NotFound), IpcErrorCode::FileNotFound);
        assert_eq!(code(io::ErrorKind::PermissionDenied), IpcErrorCode::AccessDenied);
        assert_eq!(code(io::ErrorKind::StorageFull), IpcErrorCode::DiskFull);
        assert_eq!(code(io::ErrorKind::ReadOnlyFilesystem), IpcErrorCode::ReadOnlyLocation);
        assert_eq!(
            code(io::ErrorKind::NetworkUnreachable),
            IpcErrorCode::LocationUnavailable
        );
        assert_eq!(code(io::ErrorKind::InvalidData), IpcErrorCode::Io);
    }

    #[test]
    fn windows_codes_the_std_hides_are_told_apart() {
        for (raw, expected) in [
            (32, Some(IpcErrorCode::FileInUse)),
            (33, Some(IpcErrorCode::FileInUse)),
            (21, Some(IpcErrorCode::LocationUnavailable)),
            (53, Some(IpcErrorCode::LocationUnavailable)),
            (67, Some(IpcErrorCode::LocationUnavailable)),
            // ERROR_FILE_NOT_FOUND e ERROR_PATH_NOT_FOUND: quem decide é a raiz do caminho.
            (2, None),
            (3, None),
        ] {
            assert_eq!(windows_code(raw), expected, "código {raw}");
        }
    }

    #[test]
    fn a_missing_file_a_folder_and_a_missing_drive_are_three_answers() -> TestResult {
        let dir = tempfile::tempdir()?;
        let not_found = io::Error::from(io::ErrorKind::NotFound);
        let missing = IpcError::reading(&dir.path().join("sumiu.pdf"), &not_found);
        assert_eq!(missing.code, IpcErrorCode::FileNotFound);

        let denied = io::Error::from(io::ErrorKind::PermissionDenied);
        let folder = IpcError::reading(dir.path(), &denied);
        assert_eq!(folder.code, IpcErrorCode::IsAFolder);

        #[cfg(windows)]
        {
            let free_drive = ('D'..='Z')
                .map(|letter| format!("{letter}:\\"))
                .find(|root| !Path::new(root).exists())
                .ok_or("todas as letras de unidade estão em uso")?;
            let gone = IpcError::reading(&Path::new(&free_drive).join("a.pdf"), &not_found);
            assert_eq!(gone.code, IpcErrorCode::LocationUnavailable);
        }
        Ok(())
    }
}
