//! A abertura do documento: a senha, a cifra e a tabela de referências que não confere.

use std::io::Read as _;

use lopdf::xref::XrefRecovery;
use lopdf::{Dictionary, Document, EncryptionState, LoadOptions, Object};

use crate::collect::resolve_dict;
use crate::error::OpenError;
use crate::index::MAX_OBJECT_STREAM_BYTES;

/// O que se acrescenta ao arquivo para o `lopdf` ignorar a tabela de referências e varrer o
/// conteúdo atrás dos objetos: um ponteiro para uma tabela que não existe, que por ser o
/// último é o que vale. Ele só varre por conta própria quando a tabela não se lê; quando ela
/// se lê e aponta para o lugar errado, segue em frente com objetos faltando.
const FORCE_SCAN: &[u8] = b"\nstartxref\n0\n%%EOF\n";

/// Abre o PDF pela tabela de referências dele, como qualquer leitor.
pub fn load(bytes: &[u8], password: Option<&str>) -> Result<Document, OpenError> {
    let document = Document::load_mem_with_options(bytes, options(password)).map_err(open_error)?;
    if was_scanned(&document) {
        return with_catalog(document);
    }
    check_encryption(&document)?;
    Ok(document)
}

/// Abre o PDF varrendo o arquivo atrás dos objetos, sem olhar a tabela de referências.
pub fn load_scanning(bytes: &[u8], password: Option<&str>) -> Result<Document, OpenError> {
    let document = Document::load_from_with_options(bytes.chain(FORCE_SCAN), options(password)).map_err(open_error)?;
    with_catalog(document)
}

/// Se a leitura do documento já foi pela varredura, e repeti-la não traria nada de novo.
pub fn was_scanned(document: &Document) -> bool {
    document.xref_recovery == Some(XrefRecovery::Reconstructed)
}

/// Se o documento tem por onde começar: o catálogo e, sendo cifrado, a chave da cifra.
pub fn is_readable(document: &Document) -> bool {
    has_catalog(document) && !has_lost_encryption(document)
}

/// Se o `/Root` leva a um catálogo de fato: o que tem a árvore de páginas.
fn has_catalog(document: &Document) -> bool {
    document.catalog().is_ok_and(|catalog| catalog.has(b"Pages"))
}

/// O documento lido pela varredura, com o catálogo achado de um jeito ou de outro: se o
/// `/Root` não leva a ele, vale o último objeto que se diz um, o da gravação mais recente.
fn with_catalog(mut document: Document) -> Result<Document, OpenError> {
    check_encryption(&document)?;
    if has_lost_encryption(&document) {
        return Err(OpenError::UnsupportedEncryption);
    }
    if !has_catalog(&document) {
        let catalog = document
            .objects
            .iter()
            .rev()
            .find(|(_, object)| object.as_dict().is_ok_and(|dict| dict.has_type(b"Catalog")))
            .map(|(&id, _)| id)
            .ok_or(OpenError::MissingCatalog)?;
        document.trailer.set("Root", catalog);
    }
    Ok(document)
}

fn options(password: Option<&str>) -> LoadOptions {
    LoadOptions {
        password: password.map(str::to_owned),
        max_decompressed_size: Some(MAX_OBJECT_STREAM_BYTES),
        ..LoadOptions::default()
    }
}

fn open_error(error: lopdf::Error) -> OpenError {
    match error {
        lopdf::Error::InvalidPassword => OpenError::WrongPassword,
        other => OpenError::Malformed(other),
    }
}

/// Confere se o conteúdo do documento está legível: decifrado, ou nunca cifrado.
fn check_encryption(document: &Document) -> Result<(), OpenError> {
    if let Some(state) = &document.encryption_state {
        return if state_is_supported(state) {
            Ok(())
        } else {
            Err(OpenError::UnsupportedEncryption)
        };
    }
    match resolve_dict(document, document.trailer.get(b"Encrypt").ok()) {
        None => Ok(()),
        // Sem a senha certa o `lopdf` ainda devolve o documento, com o conteúdo cifrado e
        // sem estado de decifragem: os nomes e os streams seriam ruído.
        Some(dictionary) if dictionary_is_supported(dictionary) => Err(OpenError::PasswordRequired),
        Some(_) => Err(OpenError::UnsupportedEncryption),
    }
}

/// Se o documento se diz cifrado e a descrição da cifra não se acha.
fn has_lost_encryption(document: &Document) -> bool {
    let encrypt = document.trailer.get(b"Encrypt").ok();
    encrypt.is_some() && document.encryption_state.is_none() && resolve_dict(document, encrypt).is_none()
}

/// Se o `lopdf` decifrou o documento de verdade.
///
/// O PDF pode deixar os textos ou os streams em claro e cifrar o resto — é o que faz a opção
/// de proteger só os anexos. O `lopdf` não prevê isso e "decifra" o que já estava em claro,
/// o que estraga nomes e conteúdo sem erro nenhum.
fn state_is_supported(state: &EncryptionState) -> bool {
    let has_filter = |name: &[u8]| state.crypt_filters().contains_key(name);
    state.version() < 4 || (has_filter(state.default_stream_filter()) && has_filter(state.default_string_filter()))
}

/// O mesmo que [`state_is_supported`], antes da senha: pedi-la para depois dizer que a
/// proteção não é suportada faria o usuário procurá-la à toa.
fn dictionary_is_supported(dictionary: &Dictionary) -> bool {
    let name = |key: &[u8]| dictionary.get(key).and_then(Object::as_name).ok();
    let encrypts = |key: &[u8]| name(key).is_some_and(|filter| filter != b"Identity");
    let version = dictionary.get(b"V").and_then(Object::as_i64).unwrap_or(0);
    name(b"Filter") == Some(b"Standard") && (version < 4 || (encrypts(b"StmF") && encrypts(b"StrF")))
}
