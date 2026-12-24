//! Os erros do índice de anexos: o da abertura do PDF e o da extração de um anexo.
//!
//! São dois tipos porque as falhas são de momentos diferentes e quem as trata também: a da
//! abertura decide se o painel de anexos existe (e se pede senha), a da extração é de um
//! anexo só, e os outros continuam utilizáveis.

use crate::index::AttachmentId;

/// Por que o PDF não abriu para a leitura dos anexos ou das assinaturas.
#[derive(Debug, thiserror::Error)]
pub enum OpenError {
    /// O PDF é cifrado com senha de usuário, e nenhuma senha foi dada.
    #[error("the PDF is encrypted and requires a password")]
    PasswordRequired,
    /// A senha dada não abre o PDF.
    #[error("the password does not open the PDF")]
    WrongPassword,
    /// O PDF usa uma proteção que o leitor não sabe desfazer — a que cifra só os anexos, ou
    /// a que depende de certificado. A senha não ajuda.
    #[error("the PDF uses an unsupported encryption")]
    UnsupportedEncryption,
    /// O arquivo tem a forma de um PDF, mas não o objeto que diz o que ele contém: nada se
    /// sabe dos anexos, nem que não há nenhum.
    #[error("the PDF has no document catalog")]
    MissingCatalog,
    /// O arquivo tem dados de assinatura, e nem todos os campos do formulário se leem: não dá
    /// para mostrar assinatura nenhuma, nem para dizer que não há.
    #[error("the PDF has signature data that could not be reached")]
    UnreadableSignatures,
    /// O arquivo não é um PDF que o leitor consiga interpretar.
    #[error("no PDF object could be found in the file")]
    Malformed,
    /// Ler a estrutura do arquivo custaria mais do que se dispõe a gastar com um do tamanho
    /// dele. O PDF comum não chega perto disso; o montado para esgotar a memória, sim.
    #[error("reading the PDF structure costs more than its size allows")]
    TooCostly,
}

/// Por que um anexo não pôde ser extraído.
#[derive(Debug, thiserror::Error)]
pub enum ExtractError {
    /// O id não é de nenhum anexo deste índice.
    #[error("there is no attachment {0} in this document")]
    UnknownAttachment(AttachmentId),
    /// O anexo produz mais bytes que o limite da extração.
    #[error("the attachment exceeds the extraction limit of {limit} bytes")]
    TooLarge {
        /// O limite que a extração aplicou.
        limit: u64,
    },
    /// Nada do stream do anexo pôde ser decodificado (filtro desconhecido ou dado
    /// corrompido desde o começo).
    #[error("the attachment stream could not be decoded: {0}")]
    Decode(#[source] lopdf::Error),
}
