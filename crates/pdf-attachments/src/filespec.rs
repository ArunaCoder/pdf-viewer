//! A leitura de uma especificação de arquivo: o nome, a descrição, os parâmetros e o
//! stream que guarda os bytes (PDF 32000-1 §7.11.3 e §7.11.4).

use lopdf::{Dictionary, Document, Object, ObjectId, Stream};

use crate::collect::{Filespec, Found, resolve_dict};
use crate::date::PdfDate;
use crate::index::UnreadableReason;
use crate::reader::Reader;

/// As chaves de nome da especificação, na ordem de preferência: `/UF` é a única em Unicode
/// garantido; `/F` é a de compatibilidade; as três últimas são de plataforma, obsoletas
/// desde o PDF 1.7, e só aparecem em arquivo antigo.
const NAME_KEYS: [&[u8]; 5] = [b"UF", b"F", b"Unix", b"Mac", b"DOS"];

/// As chaves do `/EF` que apontam para o stream embutido, na mesma preferência.
const STREAM_KEYS: [&[u8]; 5] = [b"UF", b"F", b"Unix", b"Mac", b"DOS"];

/// O que a especificação e o stream dizem do anexo, além do nome.
pub struct Details {
    pub description: Option<String>,
    pub mime_type: Option<String>,
    pub declared_size: Option<u64>,
    pub created: Option<PdfDate>,
    pub modified: Option<PdfDate>,
    pub checksum: Option<[u8; 16]>,
    pub relationship: Option<String>,
}

/// O nome que a especificação dá ao arquivo, sem caminho.
pub fn name_of(reader: &Reader<'_>, filespec: Filespec<'_>) -> Option<String> {
    let name = match filespec {
        Filespec::Dictionary(dict) => NAME_KEYS.iter().find_map(|key| text_value(reader, dict, key)),
        Filespec::Path(path) => reader.text(path),
    }?;
    let name = last_component(&name);
    (!name.is_empty()).then(|| name.to_owned())
}

/// O stream que guarda os bytes do arquivo, com o id que o identifica. A especificação sem
/// `/EF` é de arquivo **externo** (o PDF só cita um caminho); com `/EF` mas sem nenhuma chave
/// que leve a um stream, está quebrada.
pub fn embedded_stream<'a>(
    document: &'a Document,
    filespec: Filespec<'a>,
) -> Result<(ObjectId, &'a Stream), UnreadableReason> {
    let Filespec::Dictionary(filespec) = filespec else {
        return Err(UnreadableReason::NotEmbedded);
    };
    let embedded = filespec.get(b"EF").map_err(|_| UnreadableReason::NotEmbedded)?;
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
pub fn details(reader: &Reader<'_>, found: &Found<'_>, stream: &Stream) -> Details {
    let filespec = match found.filespec {
        Filespec::Dictionary(dict) => Some(dict),
        Filespec::Path(_) => None,
    };
    let params = resolve_dict(reader.document, stream.dict.get(b"Params").ok());
    let date = |key: &[u8]| {
        params
            .and_then(|params| text_value(reader, params, key))
            .and_then(|text| PdfDate::parse(&text))
    };
    Details {
        description: filespec
            .and_then(|filespec| text_value(reader, filespec, b"Desc"))
            .or_else(|| reader.text(found.annotation_text?)),
        mime_type: reader.name(&stream.dict, b"Subtype").filter(|mime| mime.contains('/')),
        declared_size: params
            .and_then(|params| reader.value(params, b"Size")?.as_i64().ok())
            .and_then(|size| u64::try_from(size).ok()),
        created: date(b"CreationDate"),
        modified: date(b"ModDate"),
        checksum: params.and_then(|params| checksum(reader.value(params, b"CheckSum")?.as_str().ok()?)),
        relationship: filespec.and_then(|filespec| reader.name(filespec, b"AFRelationship")),
    }
}

/// O texto de `key` em `dict`, decodificado para exibição.
fn text_value(reader: &Reader<'_>, dict: &Dictionary, key: &[u8]) -> Option<String> {
    reader.text(dict.get(key).ok()?)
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
