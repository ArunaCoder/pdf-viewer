//! A leitura de uma especificação de arquivo: o nome, a descrição, os parâmetros e o
//! stream que guarda os bytes (PDF 32000-1 §7.11.3 e §7.11.4).

use lopdf::{Dictionary, Document, Object, ObjectId, Stream};

use crate::collect::{Found, resolve_dict};
use crate::date::PdfDate;
use crate::index::UnreadableReason;
use crate::text::display_text;

/// As chaves de nome da especificação, na ordem de preferência: `/UF` é a única em Unicode
/// garantido; `/F` é a de compatibilidade; as três últimas são de plataforma, obsoletas
/// desde o PDF 1.7, e só aparecem em arquivo antigo.
const NAME_KEYS: [&[u8]; 5] = [b"UF", b"F", b"Unix", b"Mac", b"DOS"];

/// As chaves do `/EF` que apontam para o stream embutido, na mesma preferência.
const STREAM_KEYS: [&[u8]; 5] = [b"UF", b"F", b"Unix", b"Mac", b"DOS"];

/// Tudo o que a especificação diz do anexo, ainda sem o id que o índice atribui nem os
/// bytes.
pub struct Draft {
    pub name: Option<String>,
    pub description: Option<String>,
    pub mime_type: Option<String>,
    pub declared_size: Option<u64>,
    pub created: Option<PdfDate>,
    pub modified: Option<PdfDate>,
    pub checksum: Option<[u8; 16]>,
    pub relationship: Option<String>,
}

/// O nome que a especificação dá ao arquivo, sem caminho, ou a chave da árvore de nomes.
pub fn name_of(document: &Document, found: &Found<'_>) -> Option<String> {
    NAME_KEYS
        .iter()
        .find_map(|key| text_value(document, &found.filespec, key))
        .map(|name| last_component(&name).to_owned())
        .filter(|name| !name.is_empty())
        .or_else(|| found.tree_key.clone())
}

/// O stream que guarda os bytes do arquivo, com o id que o identifica. A especificação sem
/// `/EF` é de arquivo **externo** (o PDF só cita um caminho); com `/EF` mas sem nenhuma chave
/// que leve a um stream, está quebrada.
pub fn embedded_stream<'a>(
    document: &'a Document,
    found: &'a Found<'_>,
) -> Result<(ObjectId, &'a Stream), UnreadableReason> {
    let embedded = found.filespec.get(b"EF").map_err(|_| UnreadableReason::NotEmbedded)?;
    let embedded = resolve_dict(document, Some(embedded)).ok_or(UnreadableReason::MissingStream)?;
    STREAM_KEYS
        .iter()
        .find_map(|key| match document.dereference(embedded.get(key).ok()?).ok()? {
            (Some(id), Object::Stream(stream)) => Some((id, stream)),
            _ => None,
        })
        .ok_or(UnreadableReason::MissingStream)
}

/// Lê a especificação e os parâmetros do `stream` que [`embedded_stream`] achou nela.
pub fn read(document: &Document, found: &Found<'_>, stream: &Stream) -> Draft {
    let filespec = &found.filespec;
    let params = resolve_dict(document, stream.dict.get(b"Params").ok());
    let date = |key: &[u8]| {
        params
            .and_then(|params| text_value(document, params, key))
            .and_then(|text| PdfDate::parse(&text))
    };
    Draft {
        name: name_of(document, found),
        description: text_value(document, filespec, b"Desc").or_else(|| found.annotation_text.clone()),
        mime_type: name_value(document, &stream.dict, b"Subtype").filter(|mime| mime.contains('/')),
        declared_size: params
            .and_then(|params| value(document, params, b"Size")?.as_i64().ok())
            .and_then(|size| u64::try_from(size).ok()),
        created: date(b"CreationDate"),
        modified: date(b"ModDate"),
        checksum: params.and_then(|params| checksum(value(document, params, b"CheckSum")?.as_str().ok()?)),
        relationship: name_value(document, filespec, b"AFRelationship"),
    }
}

/// O valor de `key` em `dict`, direto ou pela referência.
fn value<'a>(document: &'a Document, dict: &'a Dictionary, key: &[u8]) -> Option<&'a Object> {
    Some(document.dereference(dict.get(key).ok()?).ok()?.1)
}

/// O texto de `key` em `dict`, decodificado para exibição.
fn text_value(document: &Document, dict: &Dictionary, key: &[u8]) -> Option<String> {
    dict.get(key).ok().and_then(|value| display_text(document, value))
}

/// O nome PDF de `key` em `dict`, como texto. O parser já desfez os escapes `#2F`.
fn name_value(document: &Document, dict: &Dictionary, key: &[u8]) -> Option<String> {
    let name = value(document, dict, key)?.as_name().ok()?;
    let text = String::from_utf8_lossy(name);
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_owned())
}

/// O MD5 declarado em `/CheckSum`: os 16 bytes, ou os 32 dígitos hexadecimais que alguns
/// produtores gravam como texto.
///
/// Tudo zero é o valor de quem reservou o campo e não o preencheu; tomá-lo por declaração
/// faria todo anexo desse produtor parecer alterado.
fn checksum(declared: &[u8]) -> Option<[u8; 16]> {
    let bytes = declared.try_into().ok().or_else(|| from_hex(declared))?;
    (bytes != [0; 16]).then_some(bytes)
}

/// Os 16 bytes que os 32 dígitos hexadecimais de `text` representam.
fn from_hex(text: &[u8]) -> Option<[u8; 16]> {
    let (pairs, []) = text.as_chunks::<2>() else {
        return None;
    };
    let digit = |byte: u8| char::from(byte).to_digit(16).and_then(|digit| u8::try_from(digit).ok());
    let bytes: Vec<u8> = pairs
        .iter()
        .map(|&[high, low]| Some(digit(high)? * 16 + digit(low)?))
        .collect::<Option<_>>()?;
    bytes.try_into().ok()
}

/// O último componente de um caminho de especificação de arquivo, que separa com `/` e,
/// nos produtores Windows, com `\`.
fn last_component(name: &str) -> &str {
    name.rsplit(['/', '\\']).next().unwrap_or(name).trim()
}
