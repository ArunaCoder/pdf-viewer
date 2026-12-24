//! A decodificação dos bytes de um anexo, com a notícia de quando eles saíram danificados.
//!
//! O `lopdf` decodifica os filtros, mas engole o erro do Flate e devolve o que conseguiu:
//! serve para desenhar uma página, e não para um arquivo que o usuário vai guardar achando
//! que está inteiro. Aqui o Flate — o filtro de quase todo anexo — é lido de forma estrita,
//! até o marcador de fim e a soma de verificação dele; os outros filtros são do `lopdf`, uma
//! camada por vez.
//!
//! O que se recuperou de um conteúdo danificado ainda é entregue, porque pode ser útil. Quem
//! recebe é que precisa saber.

use std::borrow::Cow;

use flate2::{Decompress, FlushDecompress, Status};
use lopdf::filters::png;
use lopdf::{DecompressError, Dictionary, Document, Object, Stream, dictionary};

use crate::collect::resolve_array;
use crate::reader::Reader;

/// O máximo de filtros empilhados num stream. Um anexo real tem um ou dois, e cada camada a
/// mais é uma descompressão inteira que o autor do PDF pede ao leitor.
const MAX_FILTERS: usize = 8;

/// De quanto em quanto a saída da descompressão cresce, no mínimo.
const OUTPUT_STEP: usize = 64 * 1024;

/// Os bytes do cabeçalho do zlib, antes do primeiro bloco comprimido.
const ZLIB_HEADER_BYTES: usize = 2;

/// Os bytes da soma de verificação do zlib, depois do último bloco.
const ZLIB_CHECKSUM_BYTES: usize = 4;

/// Por que o conteúdo não se decodificou.
pub enum DecodeError {
    /// A saída passa do limite dado.
    TooLarge,
    /// O filtro não é conhecido, ou nada se recuperou.
    Invalid(lopdf::Error),
}

impl From<lopdf::Error> for DecodeError {
    fn from(error: lopdf::Error) -> Self {
        match error {
            lopdf::Error::Decompress(DecompressError::MemoryLimitExceeded { .. }) => Self::TooLarge,
            other => Self::Invalid(other),
        }
    }
}

/// O conteúdo decodificado.
pub struct Decoded {
    pub bytes: Vec<u8>,
    /// Se falta uma parte, ou se o que saiu não confere com a soma do próprio filtro.
    pub damaged: bool,
}

/// O conteúdo de um anexo como está no PDF — decifrado, mas ainda codificado — e o caminho
/// para decodificá-lo.
pub struct EncodedFile {
    content: Vec<u8>,
    /// `None` quando o stream pede mais filtros do que se aceita.
    layers: Option<Vec<Layer>>,
    /// Se o fim do conteúdo é um palpite, porque o PDF não diz o tamanho dele.
    has_guessed_end: bool,
}

/// Um filtro e os parâmetros dele, com as referências já seguidas.
struct Layer {
    filter: Filter,
    params: Params,
}

/// Os filtros que se desfazem. Os de imagem ficam de fora: um arquivo anexado não os usa.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Filter {
    Flate,
    Lzw,
    Ascii85,
    AsciiHex,
    RunLength,
    Brotli,
    Unknown,
}

/// Os parâmetros que mudam a decodificação de algum dos filtros.
#[derive(Default)]
struct Params {
    predictor: Option<i64>,
    columns: Option<i64>,
    colors: Option<i64>,
    bits_per_component: Option<i64>,
    early_change: Option<i64>,
}

impl EncodedFile {
    /// O conteúdo de `stream`. `source` são os bytes do PDF, quando dá para voltar a eles:
    /// sem `/Length`, o leitor não sabe onde o conteúdo acaba e entrega o stream vazio.
    pub fn new(reader: &Reader<'_>, stream: &Stream, source: Option<&[u8]>) -> Self {
        let recovered = source
            .filter(|_| stream.content.is_empty() && !has_length(reader.document, &stream.dict))
            .zip(stream.start_position)
            .and_then(|(source, start)| content_until_endstream(reader, source, start));
        let content = recovered.unwrap_or(&stream.content);
        reader.charge(content.len());
        Self {
            has_guessed_end: recovered.is_some(),
            content: content.to_vec(),
            layers: layers(reader, &stream.dict),
        }
    }

    /// Desfaz os filtros, na ordem em que o PDF os lista, sem deixar nenhuma camada passar
    /// de `max_output` bytes.
    pub fn decode(&self, max_output: usize) -> Result<Decoded, DecodeError> {
        let Some(layers) = &self.layers else {
            return Err(invalid("too many filters in the stream"));
        };
        if self.content.len() > max_output && layers.is_empty() {
            return Err(DecodeError::TooLarge);
        }
        // Sem filtro, só o tamanho diria onde o conteúdo acaba.
        let mut damaged = self.has_guessed_end && layers.is_empty();
        let mut bytes = Cow::Borrowed(self.content.as_slice());
        for layer in layers {
            let output = layer.decode(bytes, max_output)?;
            damaged |= output.damaged;
            bytes = Cow::Owned(output.bytes);
        }
        Ok(Decoded {
            bytes: bytes.into_owned(),
            damaged,
        })
    }
}

impl Layer {
    fn decode(&self, input: Cow<'_, [u8]>, max_output: usize) -> Result<Decoded, DecodeError> {
        let output = if self.filter == Filter::Flate {
            inflate(&input, max_output)?
        } else {
            Decoded {
                bytes: self.decode_with_lopdf(input.into_owned(), max_output)?,
                damaged: false,
            }
        };
        if !matches!(self.filter, Filter::Flate | Filter::Lzw) {
            return Ok(output);
        }
        Ok(Decoded {
            bytes: undo_predictor(output.bytes, &self.params)?,
            damaged: output.damaged,
        })
    }

    /// Um filtro só, pelo `lopdf`. O preditor fica de fora: ele reservaria a linha que os
    /// parâmetros pedem sem conferir se há dados para ela.
    fn decode_with_lopdf(&self, mut input: Vec<u8>, max_output: usize) -> Result<Vec<u8>, DecodeError> {
        if self.filter == Filter::Ascii85
            && let Some(rest) = input.trim_ascii_start().strip_prefix(b"<~")
        {
            // A marca de início é do Ascii85 fora do PDF, e o PDF não a prevê.
            input = rest.to_vec();
        }
        let mut dict = dictionary! { "Filter" => Object::Name(self.filter.name().to_vec()) };
        if let Some(early_change) = self.params.early_change {
            dict.set("DecodeParms", dictionary! { "EarlyChange" => early_change });
        }
        Ok(Stream::new(dict, input).decompressed_content_with_limit(max_output)?)
    }
}

impl Filter {
    /// O filtro de nome `name`, por extenso ou na abreviação que a especificação só admite em
    /// imagem embutida no texto da página, e que há produtor que usa em qualquer stream.
    fn from_name(name: &[u8]) -> Self {
        match name {
            b"FlateDecode" | b"Fl" => Self::Flate,
            b"LZWDecode" | b"LZW" => Self::Lzw,
            b"ASCII85Decode" | b"A85" => Self::Ascii85,
            b"ASCIIHexDecode" | b"AHx" => Self::AsciiHex,
            b"RunLengthDecode" | b"RL" => Self::RunLength,
            b"BrotliDecode" => Self::Brotli,
            _ => Self::Unknown,
        }
    }

    const fn name(self) -> &'static [u8] {
        match self {
            Self::Flate => b"FlateDecode",
            Self::Lzw => b"LZWDecode",
            Self::Ascii85 => b"ASCII85Decode",
            Self::AsciiHex => b"ASCIIHexDecode",
            Self::RunLength => b"RunLengthDecode",
            Self::Brotli => b"BrotliDecode",
            Self::Unknown => b"",
        }
    }
}

impl Params {
    fn read(reader: &Reader<'_>, dict: &Dictionary) -> Self {
        let number = |key: &[u8]| reader.value(dict, key)?.as_i64().ok();
        Self {
            predictor: number(b"Predictor"),
            columns: number(b"Columns"),
            colors: number(b"Colors"),
            bits_per_component: number(b"BitsPerComponent"),
            early_change: number(b"EarlyChange"),
        }
    }
}

fn invalid(message: impl Into<String>) -> DecodeError {
    DecodeError::Invalid(lopdf::Error::InvalidStream(message.into()))
}

fn has_length(document: &Document, dict: &Dictionary) -> bool {
    dict.get(b"Length")
        .and_then(|length| document.dereference(length))
        .is_ok_and(|(_, length)| length.as_i64().is_ok())
}

/// Os bytes de `source` do começo do stream até o `endstream`, sem a quebra de linha que o
/// antecede. `start` só vale se a palavra `stream` estiver mesmo logo antes dele.
fn content_until_endstream<'s>(reader: &Reader<'_>, source: &'s [u8], start: usize) -> Option<&'s [u8]> {
    const END: &[u8] = b"endstream";
    let (before, after) = source.split_at_checked(start)?;
    if !before.trim_ascii_end().ends_with(b"stream") {
        return None;
    }
    let Some(end) = after.windows(END.len()).position(|window| window == END) else {
        // Nada foi copiado, mas a procura foi até o fim do arquivo.
        reader.charge(after.len());
        return None;
    };
    let content = after.get(..end)?;
    let content = content.strip_suffix(b"\n").unwrap_or(content);
    Some(content.strip_suffix(b"\r").unwrap_or(content))
}

/// Os filtros do stream na ordem de decodificação, ou `None` se passam de [`MAX_FILTERS`].
/// O `/Crypt` não entra: ele descreve a cifra, e o documento já está decifrado.
fn layers(reader: &Reader<'_>, dict: &Dictionary) -> Option<Vec<Layer>> {
    let params = reader.value(dict, b"DecodeParms");
    let filters = resolve_array(reader.document, dict.get(b"Filter").ok())
        .or_else(|| reader.value(dict, b"Filter").map(std::slice::from_ref))
        .unwrap_or_default();
    if filters.len() > MAX_FILTERS {
        return None;
    }
    let layers = filters.iter().enumerate().filter_map(|(index, filter)| {
        let name = reader.resolve(filter).and_then(|filter| filter.as_name().ok());
        let params = match params {
            Some(Object::Array(params)) => params.get(index).and_then(|params| reader.resolve(params)),
            shared => shared,
        };
        (name != Some(b"Crypt")).then(|| Layer {
            filter: Filter::from_name(name.unwrap_or_default()),
            params: params
                .and_then(|params| params.as_dict().ok())
                .map(|params| Params::read(reader, params))
                .unwrap_or_default(),
        })
    });
    Some(layers.collect())
}

/// O que uma leitura do Flate produziu e até onde ela foi.
struct Inflated {
    bytes: Vec<u8>,
    /// Os bytes da entrada que a leitura usou.
    consumed: usize,
    /// Se a leitura chegou ao marcador de fim (e, no zlib, a soma conferiu).
    finished: bool,
    /// Se a leitura parou por falta de entrada, e não por dado inválido.
    starved: bool,
}

/// Descomprime um stream Flate, com o veredito sobre a inteireza dele.
///
/// Além do zlib em ordem, duas formas comuns também contam como inteiras, porque o último
/// bloco delas chega ao fim: a que perdeu só a soma de verificação, e a que nunca teve
/// envelope zlib. Fora disso, fica a leitura que recuperou mais, marcada como danificada.
fn inflate(input: &[u8], max_output: usize) -> Result<Decoded, DecodeError> {
    // Uma quebra de linha a mais depois de `stream` não é dado: nenhum cabeçalho zlib
    // começa com espaço em branco.
    let input = input.trim_ascii_start();
    if input.is_empty() {
        return Ok(Decoded {
            bytes: Vec::new(),
            damaged: false,
        });
    }
    let strict = inflate_pass(input, true, max_output)?;
    if strict.finished {
        return Ok(Decoded {
            bytes: strict.bytes,
            damaged: false,
        });
    }
    let after_header = input.get(ZLIB_HEADER_BYTES..).unwrap_or_default();
    let unwrapped = inflate_pass(after_header, false, max_output)?;
    if unwrapped.finished && strict.starved {
        return Ok(Decoded {
            bytes: unwrapped.bytes,
            damaged: false,
        });
    }
    let raw = inflate_pass(input, false, max_output)?;
    // Dado qualquer pode, por acaso, terminar cedo como se fosse um bloco; só vale como
    // stream sem envelope o que usou a entrada toda.
    if raw.finished && raw.consumed + ZLIB_CHECKSUM_BYTES >= input.len() {
        return Ok(Decoded {
            bytes: raw.bytes,
            damaged: false,
        });
    }
    [strict, unwrapped]
        .into_iter()
        .map(|pass| pass.bytes)
        .max_by_key(Vec::len)
        .filter(|bytes| !bytes.is_empty())
        .map(|bytes| Decoded { bytes, damaged: true })
        .ok_or_else(|| invalid("corrupt deflate stream"))
}

fn inflate_pass(input: &[u8], has_envelope: bool, max_output: usize) -> Result<Inflated, DecodeError> {
    let mut inflater = Decompress::new(has_envelope);
    let mut output = Vec::new();
    let result = loop {
        // Memória que acaba é o mesmo problema que o limite: o anexo não cabe aqui.
        output.try_reserve(OUTPUT_STEP).map_err(|_| DecodeError::TooLarge)?;
        let consumed = usize::try_from(inflater.total_in()).unwrap_or(usize::MAX);
        let before = output.len();
        let rest = input.get(consumed..).unwrap_or_default();
        let status = inflater.decompress_vec(rest, &mut output, FlushDecompress::None);
        if output.len() > max_output {
            return Err(DecodeError::TooLarge);
        }
        let is_stuck = output.len() == before && inflater.total_in() == u64::try_from(consumed).unwrap_or(u64::MAX);
        match status {
            Ok(Status::Ok | Status::BufError) if !is_stuck => {}
            other => break other,
        }
    };
    Ok(Inflated {
        bytes: output,
        consumed: usize::try_from(inflater.total_in()).unwrap_or(usize::MAX),
        finished: matches!(result, Ok(Status::StreamEnd)),
        starved: matches!(result, Ok(Status::Ok | Status::BufError)),
    })
}

/// Desfaz o preditor de `/DecodeParms`, a diferença entre linhas que alguns produtores
/// aplicam antes de comprimir (PDF 32000-1 §7.4.4.4).
///
/// O tamanho da linha vem do PDF e é só um número: maior que os dados, ele não descreve
/// nada, e reservá-lo esgotaria a memória.
fn undo_predictor(data: Vec<u8>, params: &Params) -> Result<Vec<u8>, DecodeError> {
    let number = |value: Option<i64>, default: usize| value.map_or(Some(default), |value| usize::try_from(value).ok());
    let predictor = number(params.predictor, 1).unwrap_or(1);
    if predictor <= 1 || data.is_empty() {
        return Ok(data);
    }
    let sizes = number(params.columns, 1)
        .zip(number(params.colors, 1))
        .zip(number(params.bits_per_component, 8));
    let row = sizes.and_then(|((columns, colors), bits)| {
        let pixel_bits = colors.checked_mul(bits)?;
        let row_bytes = columns.checked_mul(pixel_bits)?.div_ceil(8);
        (1..=data.len()).contains(&row_bytes).then_some(Row {
            bytes: row_bytes,
            pixel_bytes: pixel_bits.div_ceil(8),
            has_whole_bytes: bits == 8,
        })
    });
    let row = row.ok_or_else(|| invalid("the predictor row does not fit the data"))?;
    match predictor {
        2 if row.has_whole_bytes => Ok(undo_tiff_predictor(data, &row)),
        2 => Err(DecodeError::Invalid(lopdf::Error::Unimplemented(
            "TIFF predictor with packed components",
        ))),
        _ => undo_png_predictor(data, &row),
    }
}

/// A linha que o preditor compara com a anterior.
struct Row {
    bytes: usize,
    pixel_bytes: usize,
    has_whole_bytes: bool,
}

/// Cada linha PNG vem com um byte na frente, que diz o filtro dela. A última pode vir
/// curta: completa-se com zeros, que saem de novo no fim.
fn undo_png_predictor(mut data: Vec<u8>, row: &Row) -> Result<Vec<u8>, DecodeError> {
    let stride = row.bytes + 1;
    let padding = data.len().next_multiple_of(stride) - data.len();
    data.resize(data.len() + padding, 0);
    let mut output =
        png::decode_frame(&data, row.pixel_bytes, row.bytes).map_err(|error| invalid(error.to_string()))?;
    output.truncate(output.len().saturating_sub(padding));
    Ok(output)
}

fn undo_tiff_predictor(mut data: Vec<u8>, row: &Row) -> Vec<u8> {
    for line in data.chunks_mut(row.bytes) {
        let mut left = vec![0_u8; row.pixel_bytes];
        for pixel in line.chunks_mut(row.pixel_bytes) {
            for (byte, left) in pixel.iter_mut().zip(&mut left) {
                *byte = byte.wrapping_add(*left);
                *left = *byte;
            }
        }
    }
    data
}

#[cfg(test)]
mod tests {
    use std::io::{self, Write};

    use flate2::Compression;
    use flate2::write::ZlibEncoder;
    use lopdf::{Dictionary, Document, Object, Stream, dictionary};

    use super::{DecodeError, Decoded, EncodedFile, MAX_FILTERS, Reader};

    const LIMIT: usize = 1 << 20;

    fn zlib(content: &[u8]) -> io::Result<Vec<u8>> {
        let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(content)?;
        encoder.finish()
    }

    fn decode(dict: Dictionary, content: Vec<u8>) -> Result<Decoded, DecodeError> {
        let document = Document::new();
        let reader = Reader::new(&document, LIMIT);
        EncodedFile::new(&reader, &Stream::new(dict, content), None).decode(LIMIT)
    }

    fn inflate(content: Vec<u8>) -> Option<(Vec<u8>, bool)> {
        decode(dictionary! { "Filter" => "FlateDecode" }, content)
            .ok()
            .map(|decoded| (decoded.bytes, decoded.damaged))
    }

    fn text() -> Vec<u8> {
        (0..400_u32)
            .flat_map(|n| format!("linha {}\n", n.wrapping_mul(2_654_435_761)).into_bytes())
            .collect()
    }

    #[test]
    fn a_whole_stream_is_not_damaged() -> io::Result<()> {
        let packed = zlib(&text())?;
        assert_eq!(inflate(packed.clone()), Some((text(), false)));

        let mut after_a_line_break = b"\r\n".to_vec();
        after_a_line_break.extend_from_slice(&packed);
        after_a_line_break.extend_from_slice(b"\r\n");
        assert_eq!(inflate(after_a_line_break), Some((text(), false)));
        assert_eq!(inflate(Vec::new()), Some((Vec::new(), false)), "arquivo vazio");
        Ok(())
    }

    #[test]
    fn a_missing_checksum_or_envelope_loses_no_data() -> io::Result<()> {
        let packed = zlib(&text())?;
        for cut in 1..=4 {
            let without_checksum = packed.get(..packed.len() - cut).unwrap_or_default().to_vec();
            assert_eq!(inflate(without_checksum), Some((text(), false)), "sem {cut} bytes");
        }
        let bare = packed.get(2..packed.len() - 4).unwrap_or_default().to_vec();
        assert_eq!(inflate(bare), Some((text(), false)), "deflate sem envelope zlib");
        Ok(())
    }

    #[test]
    fn a_cut_or_altered_stream_is_damaged_and_keeps_what_was_recovered() -> io::Result<()> {
        let packed = zlib(&text())?;
        for size in [packed.len() / 4, packed.len() / 2, packed.len() - 8] {
            let cut = packed.get(..size).unwrap_or_default().to_vec();
            let (bytes, damaged) = inflate(cut).unwrap_or_default();
            assert!(damaged, "cortado em {size}");
            assert!(!bytes.is_empty() && text().starts_with(&bytes));
        }
        let mut wrong_checksum = packed;
        if let Some(last) = wrong_checksum.last_mut() {
            *last ^= 1;
        }
        assert_eq!(inflate(wrong_checksum), Some((text(), true)), "a soma não confere");
        assert_eq!(inflate(b"isto nao e deflate".to_vec()), None, "nada a recuperar");
        Ok(())
    }

    #[test]
    fn the_limit_holds_for_every_layer() -> io::Result<()> {
        let bomb = zlib(&vec![0; LIMIT + 1])?;
        let one = dictionary! { "Filter" => "FlateDecode" };
        assert!(matches!(decode(one, bomb.clone()), Err(DecodeError::TooLarge)));
        let twice: Vec<Object> = vec!["FlateDecode".into(), "FlateDecode".into()];
        let nested = decode(dictionary! { "Filter" => twice }, zlib(&bomb)?);
        assert!(matches!(nested, Err(DecodeError::TooLarge)));
        let too_many: Vec<Object> = vec!["FlateDecode".into(); MAX_FILTERS + 1];
        let refused = decode(dictionary! { "Filter" => too_many }, zlib(b"x")?);
        assert!(matches!(refused, Err(DecodeError::Invalid(_))));
        assert!(matches!(
            decode(Dictionary::new(), vec![0; LIMIT + 1]),
            Err(DecodeError::TooLarge)
        ));
        Ok(())
    }

    #[test]
    fn predictors_are_undone() -> io::Result<()> {
        let with = |predictor: i64, colors: i64| {
            dictionary! {
                "Filter" => "FlateDecode",
                "DecodeParms" => dictionary! { "Predictor" => predictor, "Columns" => 4, "Colors" => colors },
            }
        };
        let bytes = |decoded: Result<Decoded, DecodeError>| decoded.ok().map(|decoded| decoded.bytes);
        let up = zlib(&[2, 1, 2, 3, 4, 2, 1, 1, 1, 1])?;
        assert_eq!(bytes(decode(with(12, 1), up)), Some(vec![1, 2, 3, 4, 2, 3, 4, 5]));
        let short_row = zlib(&[0, 1, 2, 3, 4, 0, 9])?;
        assert_eq!(bytes(decode(with(15, 1), short_row)), Some(vec![1, 2, 3, 4, 9]));
        let left = zlib(&[1, 10, 1, 1, 1, 1, 1, 1])?;
        assert_eq!(bytes(decode(with(2, 2), left)), Some(vec![1, 10, 2, 11, 3, 12, 4, 13]));
        Ok(())
    }

    /// O tamanho da linha é só um número do PDF; reservá-lo antes de olhar os dados derrubaria
    /// o app.
    #[test]
    fn a_predictor_row_larger_than_the_data_is_refused() -> io::Result<()> {
        for columns in [0, 1_000, 4_000_000_000, i64::MAX, -1] {
            for predictor in [2, 12] {
                let dict = dictionary! {
                    "Filter" => "FlateDecode",
                    "DecodeParms" => dictionary! { "Predictor" => predictor, "Columns" => columns },
                };
                let refused = decode(dict, zlib(&[0; 100])?);
                assert!(matches!(refused, Err(DecodeError::Invalid(_))), "{columns} colunas");
            }
        }
        Ok(())
    }
}
