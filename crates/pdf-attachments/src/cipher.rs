//! A cifra do documento: se a senha serve, e a decifragem do que se lê.
//!
//! A criptografia é do `lopdf`, que a oferece sobre um documento; o que ele precisa ver é só o
//! dicionário `/Encrypt` e o identificador do arquivo.

use std::sync::Arc;

use lopdf::encryption::crypt_filters::CryptFilter;
use lopdf::encryption::{PasswordAlgorithm, decrypt_object};
use lopdf::{Dictionary, Document, EncryptionState, Object, ObjectId};

use crate::decode::{DecodeError, invalid};
use crate::error::OpenError;
use crate::pdf::Pdf;

/// O maior texto do dicionário da cifra. Os da especificação têm até 127 bytes, e a
/// derivação da chave os repete dezenas de vezes.
const MAX_KEY_TEXT_BYTES: usize = 1024;

/// O maior número de entradas do dicionário da cifra; a especificação prevê menos de vinte.
const MAX_ENTRIES: usize = 64;

/// O trabalho de decifrar um texto, além do tamanho dele: a chave é derivada a cada um.
const TEXT_WORK: usize = 128;

/// A chave do documento, com os filtros que dizem como cada parte dele foi cifrada.
pub struct Cipher {
    state: EncryptionState,
}

/// Como se decifra o conteúdo de um stream, sem precisar mais do documento.
pub struct StreamCipher {
    filter: Arc<dyn CryptFilter>,
    key: Vec<u8>,
}

impl Cipher {
    /// A cifra do documento, aberta com `password`, ou nada se ele não é cifrado. A senha
    /// vazia é sempre tentada: é a do PDF que só restringe o uso.
    pub fn open(pdf: &Pdf<'_>, password: Option<&str>) -> Result<Option<Self>, OpenError> {
        let Some(encrypt) = &pdf.table.trailer.encrypt else {
            return Ok(None);
        };
        // Sem a descrição da cifra não há como saber o que é nome e o que é ruído.
        let encrypt = pdf.resolve(encrypt).map_err(|_| OpenError::UnsupportedEncryption)?;
        let document = encrypt
            .as_dict()
            .ok()
            // Pedir a senha para depois dizer que a proteção não é suportada faria o usuário
            // procurá-la à toa.
            .filter(|dict| dictionary_is_supported(dict))
            .and_then(|dict| key_document(pdf, dict))
            .ok_or(OpenError::UnsupportedEncryption)?;
        let algorithm = PasswordAlgorithm::try_from(&document).map_err(|_| OpenError::UnsupportedEncryption)?;
        let unlock = |password: &str| {
            document.authenticate_password(password).ok()?;
            let password = algorithm.sanitize_password(password).ok()?;
            EncryptionState::decode(&document, password).ok()
        };
        let state = unlock("")
            .or_else(|| password.and_then(unlock))
            .ok_or_else(|| password.map_or(OpenError::PasswordRequired, |_| OpenError::WrongPassword))?;
        if state_is_supported(&state) {
            Ok(Some(Self { state }))
        } else {
            Err(OpenError::UnsupportedEncryption)
        }
    }

    /// Decifra os textos do objeto `id` e devolve o trabalho que deu. O texto que não se
    /// decifra fica como está, e estraga só a si mesmo.
    pub fn decipher(&self, id: ObjectId, object: &mut Object) -> usize {
        decrypt_object(&self.state, id, object).ok();
        texts(object).saturating_mul(TEXT_WORK)
    }

    /// Como se decifra o conteúdo do stream `id`; nada se ele está às claras.
    pub fn of_stream(&self, pdf: &Pdf<'_>, id: ObjectId, dict: &Dictionary) -> Option<StreamCipher> {
        let is_clear = dict.has_type(b"XRef") || (dict.has_type(b"Metadata") && !self.state.encrypt_metadata());
        if is_clear {
            return None;
        }
        let filter = match own_filter(pdf, dict) {
            // O filtro que o stream escolhe para si; o que não existe não cifra.
            Some(name) => Arc::clone(self.state.crypt_filters().get(&name)?),
            None => self.state.get_stream_filter(),
        };
        let key = filter.compute_key(self.state.file_encryption_key(), id).ok()?;
        Some(StreamCipher { filter, key })
    }
}

impl StreamCipher {
    /// O conteúdo decifrado, ainda com os filtros do stream.
    pub fn decipher(&self, content: &[u8]) -> Result<Vec<u8>, DecodeError> {
        self.filter
            .decrypt(&self.key, content)
            .map_err(|error| invalid(error.to_string()))
    }
}

/// O nome que o filtro `/Crypt` de um stream dá à cifra dele, vazio se não dá nenhum.
fn own_filter(pdf: &Pdf<'_>, dict: &Dictionary) -> Option<Vec<u8>> {
    let is_crypt = |filter: &Object| filter.as_name().is_ok_and(|name| name == b"Crypt");
    let filter = pdf.value(dict, b"Filter")?;
    let position = match filter.as_ref() {
        Object::Array(filters) => filters.iter().position(is_crypt)?,
        single => is_crypt(single).then_some(0)?,
    };
    let params = pdf.value(dict, b"DecodeParms");
    let params = match params.as_deref() {
        Some(Object::Array(params)) => params.get(position),
        single => single,
    };
    let name = params.and_then(|params| params.as_dict().ok()?.get(b"Name").ok()?.as_name().ok());
    Some(name.unwrap_or_default().to_vec())
}

/// Um documento só com o que a derivação da chave lê, ou nada se o dicionário tem um tamanho
/// que o de uma cifra não teria.
fn key_document(pdf: &Pdf<'_>, encrypt: &Dictionary) -> Option<Document> {
    const ENCRYPT_ID: ObjectId = (1, 0);
    let mut document = Document::new();
    let mut entries = Dictionary::new();
    if encrypt.len() > MAX_ENTRIES {
        return None;
    }
    for (key, value) in encrypt {
        let value = pdf.resolve(value).ok()?;
        if value.as_str().is_ok_and(|text| text.len() > MAX_KEY_TEXT_BYTES) {
            return None;
        }
        entries.set(key.clone(), value.into_owned());
    }
    document.objects.insert(ENCRYPT_ID, Object::Dictionary(entries));
    document.trailer.set("Encrypt", ENCRYPT_ID);
    if let Some(id) = pdf.table.trailer.id.as_ref().and_then(|id| pdf.resolve(id).ok()) {
        document.trailer.set("ID", id.into_owned());
    }
    Some(document)
}

/// Se o `lopdf` sabe decifrar o documento de verdade.
///
/// O PDF pode deixar os textos ou os streams em claro e cifrar o resto — é o que faz a opção
/// de proteger só os anexos. O `lopdf` não prevê isso e "decifra" o que já estava em claro,
/// o que estraga nomes e conteúdo sem erro nenhum.
fn state_is_supported(state: &EncryptionState) -> bool {
    let has_filter = |name: &[u8]| state.crypt_filters().contains_key(name);
    state.version() < 4 || (has_filter(state.default_stream_filter()) && has_filter(state.default_string_filter()))
}

/// O mesmo que [`state_is_supported`], antes da senha.
fn dictionary_is_supported(dictionary: &Dictionary) -> bool {
    let name = |key: &[u8]| dictionary.get(key).and_then(Object::as_name).ok();
    let encrypts = |key: &[u8]| name(key).is_some_and(|filter| filter != b"Identity");
    let version = dictionary.get(b"V").and_then(Object::as_i64).unwrap_or(0);
    name(b"Filter") == Some(b"Standard") && (version < 4 || (encrypts(b"StmF") && encrypts(b"StrF")))
}

/// Quantos textos há em `object`.
fn texts(object: &Object) -> usize {
    match object {
        Object::String(..) => 1,
        Object::Array(items) => items.iter().map(texts).sum(),
        Object::Dictionary(dict) => dict.iter().map(|(_, value)| texts(value)).sum(),
        _ => 0,
    }
}
