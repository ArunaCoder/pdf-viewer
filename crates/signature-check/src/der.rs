//! A leitura dos elementos ASN.1 de que são feitos o CMS e o certificado.
//!
//! Só se lê o que o módulo de cada estrutura pede, um elemento por vez, sempre com o tamanho
//! conferido contra o que sobra. A codificação é a DER, com uma folga: o tamanho indefinido da
//! BER, que muita biblioteca Java grava por fora do CMS e todo leitor de PDF aceita. O que é
//! assinado por alguém — o certificado e os atributos — tem de ser DER, e quem lê confere
//! ([`Element::is_der`]).

pub const BOOLEAN: u8 = 0x01;
pub const INTEGER: u8 = 0x02;
pub const BIT_STRING: u8 = 0x03;
pub const OCTET_STRING: u8 = 0x04;
pub const NULL: u8 = 0x05;
pub const OID: u8 = 0x06;
pub const SEQUENCE: u8 = 0x30;
pub const SET: u8 = 0x31;

/// O elemento `[n]` que embrulha outros.
pub const fn context(number: u8) -> u8 {
    0xA0 | number
}

/// O elemento `[n]` que guarda o valor direto.
pub const fn context_value(number: u8) -> u8 {
    0x80 | number
}

/// O elemento de etiqueta `tag` com `parts` dentro, uma depois da outra.
pub fn encode(tag: u8, parts: &[&[u8]]) -> Vec<u8> {
    let content = parts.concat();
    let length = content.len().to_be_bytes();
    let zeros = length.iter().take_while(|&&byte| byte == 0).count();
    let digits = length.get(zeros..).unwrap_or_default();
    let mut whole = vec![tag];
    // De 128 em diante, o primeiro byte diz em quantos vem o tamanho.
    if content.len() >= 0x80 {
        whole.push(0x80 | u8::try_from(digits.len()).unwrap_or_default());
    }
    if content.is_empty() {
        whole.push(0);
    }
    whole.extend_from_slice(digits);
    whole.extend_from_slice(&content);
    whole
}

/// Quantos tamanhos indefinidos podem estar um dentro do outro. Cada nível relê os de dentro, e
/// um CMS real tem seis.
const MAX_INDEFINITE_DEPTH: usize = 12;

/// Até onde se confere que um elemento é DER. Um certificado tem perto de dez níveis.
const MAX_DER_DEPTH: usize = 32;

/// O dado não é o ASN.1 que se esperava.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Malformed;

/// Um elemento: a etiqueta, o conteúdo, e ele inteiro como está no arquivo.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Element<'a> {
    pub tag: u8,
    pub content: &'a [u8],
    pub raw: &'a [u8],
    is_indefinite: bool,
}

impl<'a> Element<'a> {
    /// O que há dentro.
    pub const fn inside(&self) -> Reader<'a> {
        Reader { rest: self.content }
    }

    /// Se o elemento e tudo o que há dentro dele têm o tamanho declarado, como a DER exige.
    pub fn is_der(&self) -> bool {
        self.is_der_within(MAX_DER_DEPTH)
    }

    fn is_der_within(&self, depth: usize) -> bool {
        if self.is_indefinite || depth == 0 {
            return false;
        }
        let mut inside = self.inside();
        while self.tag & CONSTRUCTED != 0 && !inside.is_empty() {
            if !inside.any().is_ok_and(|element| element.is_der_within(depth - 1)) {
                return false;
            }
        }
        true
    }
}

const CONSTRUCTED: u8 = 0x20;

/// Os elementos em sequência, lidos um a um.
#[derive(Debug, Clone, Copy)]
pub struct Reader<'a> {
    rest: &'a [u8],
}

impl<'a> Reader<'a> {
    pub const fn new(bytes: &'a [u8]) -> Self {
        Self { rest: bytes }
    }

    pub const fn is_empty(&self) -> bool {
        self.rest.is_empty()
    }

    /// O que ainda não se leu.
    pub const fn rest(&self) -> &'a [u8] {
        self.rest
    }

    /// O próximo elemento, seja qual for.
    pub fn any(&mut self) -> Result<Element<'a>, Malformed> {
        let (element, rest) = element(self.rest, MAX_INDEFINITE_DEPTH)?;
        self.rest = rest;
        Ok(element)
    }

    /// O próximo elemento, que tem de ser `tag`.
    pub fn read(&mut self, tag: u8) -> Result<Element<'a>, Malformed> {
        self.optional(tag)?.ok_or(Malformed)
    }

    /// O próximo elemento, se ele for `tag`.
    pub fn optional(&mut self, tag: u8) -> Result<Option<Element<'a>>, Malformed> {
        if self.rest.first() == Some(&tag) {
            self.any().map(Some)
        } else {
            Ok(None)
        }
    }

    /// Confere que não sobrou nada.
    pub const fn end(&self) -> Result<(), Malformed> {
        if self.rest.is_empty() { Ok(()) } else { Err(Malformed) }
    }
}

/// O elemento no começo de `bytes` e o que vem depois dele.
fn element(bytes: &[u8], depth: usize) -> Result<(Element<'_>, &[u8]), Malformed> {
    let (&tag, after_tag) = bytes.split_first().ok_or(Malformed)?;
    // A etiqueta de mais de um byte não aparece em nenhuma das estruturas lidas.
    if tag & 0x1F == 0x1F {
        return Err(Malformed);
    }
    let (&first, after_first) = after_tag.split_first().ok_or(Malformed)?;
    if first == 0x80 {
        return indefinite(bytes, tag, after_first, depth);
    }
    let (length, body) = length(first, after_first)?;
    let (content, rest) = body.split_at_checked(length).ok_or(Malformed)?;
    let raw = bytes.get(..bytes.len() - rest.len()).ok_or(Malformed)?;
    Ok((
        Element {
            tag,
            content,
            raw,
            is_indefinite: false,
        },
        rest,
    ))
}

/// O tamanho que `first` começa, na única forma que a DER permite, e o que vem depois dele.
fn length(first: u8, after: &[u8]) -> Result<(usize, &[u8]), Malformed> {
    if first < 0x80 {
        return Ok((usize::from(first), after));
    }
    let count = usize::from(first & 0x7F);
    if count > 4 {
        return Err(Malformed);
    }
    let (digits, rest) = after.split_at_checked(count).ok_or(Malformed)?;
    let length = digits
        .iter()
        .fold(0_usize, |length, &digit| length << 8 | usize::from(digit));
    if digits.first() == Some(&0) || length < 0x80 {
        return Err(Malformed);
    }
    Ok((length, rest))
}

/// O elemento de tamanho indefinido, que vai até o par de zeros que o encerra.
fn indefinite<'a>(
    bytes: &'a [u8],
    tag: u8,
    body: &'a [u8],
    depth: usize,
) -> Result<(Element<'a>, &'a [u8]), Malformed> {
    if tag & CONSTRUCTED == 0 || depth == 0 {
        return Err(Malformed);
    }
    let mut rest = body;
    loop {
        if let Some(after) = rest.strip_prefix(&[0, 0]) {
            let content = body.get(..body.len() - rest.len()).ok_or(Malformed)?;
            let raw = bytes.get(..bytes.len() - after.len()).ok_or(Malformed)?;
            return Ok((
                Element {
                    tag,
                    content,
                    raw,
                    is_indefinite: true,
                },
                after,
            ));
        }
        (_, rest) = element(rest, depth - 1)?;
    }
}

#[cfg(test)]
mod tests {
    use super::{INTEGER, Malformed, OCTET_STRING, Reader, SEQUENCE, SET};

    #[test]
    fn elements_are_read_in_order_and_nothing_may_be_left() -> Result<(), Malformed> {
        let bytes = [0x30, 0x06, 0x02, 0x01, 0x05, 0x04, 0x01, 0xAA];
        let mut outer = Reader::new(&bytes);
        let sequence = outer.read(SEQUENCE)?;
        outer.end()?;
        assert_eq!(sequence.raw, bytes);
        let mut inside = sequence.inside();
        assert_eq!(inside.optional(SET)?, None);
        assert_eq!(inside.read(INTEGER)?.content, [5]);
        assert_eq!(inside.end(), Err(Malformed), "falta ler o OCTET STRING");
        assert_eq!(inside.read(OCTET_STRING)?.content, [0xAA]);
        inside.end()
    }

    #[test]
    fn a_length_has_one_form_and_fits_what_is_left() {
        let read = |bytes: &[u8]| Reader::new(bytes).any().map(|element| element.content.len());
        assert_eq!(read(&[&[0x04, 0x81, 0x80][..], &[0; 0x80]].concat()), Ok(0x80));
        for (case, bytes) in [
            ("vazio", &[][..]),
            ("sem tamanho", &[0x04]),
            ("maior que o que há", &[0x04, 0x02, 0x00]),
            ("longo sem precisar", &[0x04, 0x81, 0x01, 0x00]),
            ("com zero à esquerda", &[0x04, 0x82, 0x00, 0x80]),
            ("de cinco bytes", &[0x04, 0x85, 1, 0, 0, 0, 0]),
            ("enorme", &[0x04, 0x84, 0xFF, 0xFF, 0xFF, 0xFF]),
            ("etiqueta longa", &[0x1F, 0x01, 0x00]),
        ] {
            assert_eq!(read(bytes), Err(Malformed), "{case}");
        }
    }

    #[test]
    fn the_indefinite_length_is_read_and_is_not_der() -> Result<(), Malformed> {
        let bytes = [0x30, 0x80, 0x31, 0x80, 0x02, 0x01, 0x07, 0, 0, 0, 0, 0xFF];
        let mut reader = Reader::new(&bytes);
        let outer = reader.any()?;
        assert_eq!(reader.rest(), [0xFF]);
        assert!(!outer.is_der());
        assert_eq!(outer.raw.len(), bytes.len() - 1);
        let inner = outer.inside().read(SET)?;
        assert_eq!(inner.content, [0x02, 0x01, 0x07]);

        let hidden = [0x30, 0x07, 0x30, 0x80, 0x02, 0x01, 0x07, 0, 0];
        assert!(!Reader::new(&hidden).any()?.is_der(), "um nível abaixo também conta");
        Ok(())
    }

    #[test]
    fn deep_nesting_is_not_followed() -> Result<(), Malformed> {
        let mut bytes = vec![0x05, 0x00];
        for _ in 0..100_000 {
            let length = u32::try_from(bytes.len()).map_err(|_| Malformed)?.to_be_bytes();
            let digits: Vec<u8> = length.into_iter().skip_while(|&digit| digit == 0).collect();
            // Ao contrário, para acrescentar no fim em vez de empurrar tudo.
            bytes.extend(digits.iter().rev());
            if bytes.len() - digits.len() >= 0x80 {
                bytes.push(0x80 | u8::try_from(digits.len()).map_err(|_| Malformed)?);
            }
            bytes.push(SEQUENCE);
        }
        bytes.reverse();
        // O conteúdo mais de dentro, `05 00`, também ficou ao contrário; só a forma importa.
        assert!(!Reader::new(&bytes).any()?.is_der());
        Ok(())
    }

    #[test]
    fn indefinite_lengths_do_not_nest_without_end() {
        let nested = |levels: usize| {
            let bytes = [[0x30, 0x80].repeat(levels), vec![0; levels * 2]].concat();
            Reader::new(&bytes).any().is_ok()
        };
        assert!(nested(12));
        assert!(!nested(13));
        assert!(!nested(100_000));
        assert_eq!(
            Reader::new(&[0x30, 0x80, 0x02, 0x01, 0x07]).any().err(),
            Some(Malformed)
        );
        assert_eq!(
            Reader::new(&[0x04, 0x80, 0, 0]).any().err(),
            Some(Malformed),
            "só o que embrulha pode ter o tamanho indefinido"
        );
    }
}
