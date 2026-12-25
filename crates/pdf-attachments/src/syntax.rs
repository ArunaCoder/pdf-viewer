//! A sintaxe dos objetos do PDF (PDF 32000-1 §7.2 e §7.3): dos bytes ao valor.
//!
//! O valor é o tipo do `lopdf`, que decifra e grava com ele; a leitura é daqui porque a dele
//! interpreta o arquivo inteiro de uma vez, sem limite de memória. Aqui se lê **um** objeto,
//! no lugar pedido, e ele não passa de [`MAX_OBJECT_BYTES`].
//!
//! A tolerância é a dos leitores comuns: número malformado vale zero, chave sem valor é
//! pulada, texto hexadecimal ignora o que não é dígito. O que não se fecha — vetor,
//! dicionário, texto — é recusado, porque não se sabe onde acaba.

use lopdf::{Dictionary, Object, ObjectId, StringFormat};

/// O quanto um objeto pode ocupar depois de lido. A lista mais longa que um PDF real traz, a
/// das páginas ou dos anexos numa lista só, fica em poucos MB; dois bytes do arquivo viram
/// um item de mais de cem na memória, e é essa conta que o teto cerca.
const MAX_OBJECT_BYTES: usize = 64 * 1024 * 1024;

/// O que um item de vetor ou de dicionário ocupa: o próprio valor, a folga com que as
/// coleções crescem e, no dicionário, a chave e o índice dela.
pub const ITEM_BYTES: usize = 2 * size_of::<Object>();
pub const ENTRY_BYTES: usize = 2 * (size_of::<Object>() + size_of::<Vec<u8>>() + 2 * size_of::<usize>());

/// Quantos vetores e dicionários cabem um dentro do outro.
const MAX_DEPTH: usize = 100;

/// O que cada item acrescenta ao trabalho da leitura, além dos bytes percorridos.
const ITEM_WORK: usize = 16;

/// O objeto não se lê: malformado, cortado ou grande demais.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Unparsable;

type Parsed<T> = Result<T, Unparsable>;

/// Um objeto indireto: `7 0 obj … endobj`.
pub struct Indirect {
    pub id: ObjectId,
    pub object: Object,
    /// Onde começa o conteúdo, quando o objeto é um stream.
    pub stream_start: Option<usize>,
}

/// O leitor de objetos sobre `bytes`, na posição `at`.
pub struct Parser<'a> {
    bytes: &'a [u8],
    start: usize,
    at: usize,
    /// O quanto ainda cabe na memória, na conta de [`MAX_OBJECT_BYTES`].
    room: usize,
    items: usize,
    is_oversized: bool,
}

impl<'a> Parser<'a> {
    pub const fn new(bytes: &'a [u8], at: usize) -> Self {
        Self {
            bytes,
            start: at,
            at,
            room: MAX_OBJECT_BYTES,
            items: 0,
            is_oversized: false,
        }
    }

    pub const fn position(&self) -> usize {
        self.at
    }

    /// Se a leitura parou por tamanho ou profundidade, e não por estar malformada: o objeto
    /// existe, e é o leitor que não o quer.
    pub const fn is_oversized(&self) -> bool {
        self.is_oversized
    }

    /// O trabalho feito até aqui, na unidade de [`crate::budget::Budget`].
    pub const fn work(&self) -> usize {
        self.at.saturating_sub(self.start) + self.items.saturating_mul(ITEM_WORK)
    }

    /// Um objeto indireto, com o cabeçalho dele.
    pub fn indirect(&mut self) -> Parsed<Indirect> {
        self.skip_space();
        let id = self.header()?;
        self.skip_space();
        if self.rest().starts_with(b"endobj") {
            // O objeto vazio é `null` para os outros leitores.
            let (object, stream_start) = (Object::Null, None);
            return Ok(Indirect {
                id,
                object,
                stream_start,
            });
        }
        let start = self.at;
        let object = self.object()?;
        // A palavra desconhecida vale por `null` no lugar de um valor. No de um objeto inteiro,
        // é o que sobrou dele, e "nada" não é o que ele dizia.
        let text = self.bytes.get(start..self.at).unwrap_or_default();
        if matches!(object, Object::Null) && text != b"null" {
            return Err(Unparsable);
        }
        let stream_start = if matches!(object, Object::Dictionary(_)) {
            self.stream_start()
        } else {
            None
        };
        Ok(Indirect {
            id,
            object,
            stream_start,
        })
    }

    /// O cabeçalho `7 0 obj`, com a posição logo depois dele.
    pub fn header(&mut self) -> Parsed<ObjectId> {
        let number = self.unsigned().and_then(|number| u32::try_from(number).ok());
        self.skip_space();
        let generation = self.unsigned().and_then(|generation| u16::try_from(generation).ok());
        self.skip_space();
        let id = number.zip(generation).ok_or(Unparsable)?;
        if self.eat(b"obj") { Ok(id) } else { Err(Unparsable) }
    }

    /// O objeto que vem a seguir, com o espaço e os comentários que o antecedem.
    pub fn object(&mut self) -> Parsed<Object> {
        self.value(MAX_DEPTH)
    }

    /// Um dicionário, a forma do `trailer`.
    pub fn dictionary(&mut self) -> Parsed<Dictionary> {
        match self.object()? {
            Object::Dictionary(dict) => Ok(dict),
            _ => Err(Unparsable),
        }
    }

    /// Um número inteiro sem sinal, como os da tabela de referências.
    pub fn number(&mut self) -> Parsed<u64> {
        self.skip_space();
        self.unsigned().ok_or(Unparsable)
    }

    /// Pula o espaço e consome `keyword`, se ela vier a seguir.
    pub fn keyword(&mut self, keyword: &[u8]) -> bool {
        self.skip_space();
        self.eat(keyword)
    }

    /// Pula espaço em branco e comentários.
    fn skip_space(&mut self) {
        while let Some(byte) = self.peek() {
            if is_whitespace(byte) {
                self.at += 1;
            } else if byte == b'%' {
                self.at += self.rest().iter().take_while(|&&byte| !is_line_end(byte)).count();
            } else {
                return;
            }
        }
    }

    /// Onde começa o conteúdo do stream, se é um que vem depois do dicionário.
    fn stream_start(&mut self) -> Option<usize> {
        let before = self.at;
        if !self.keyword(b"stream") {
            self.at = before;
            return None;
        }
        self.at += self
            .rest()
            .iter()
            .take_while(|byte| matches!(byte, b' ' | b'\t'))
            .count();
        // Só o fim da linha não é conteúdo.
        self.at += match self.rest() {
            [b'\r', b'\n', ..] => 2,
            [b'\r' | b'\n', ..] => 1,
            _ => 0,
        };
        Some(self.at)
    }

    fn value(&mut self, depth: usize) -> Parsed<Object> {
        self.skip_space();
        self.items += 1;
        match self.peek().ok_or(Unparsable)? {
            b'0'..=b'9' => Ok(self.number_or_reference()),
            b'+' | b'-' | b'.' => Ok(self.signed_number()),
            b'/' => self.name().map(Object::Name),
            b'(' => self
                .literal_string()
                .map(|text| Object::String(text, StringFormat::Literal)),
            b'<' if self.rest().starts_with(b"<<") => self.dictionary_body(depth).map(Object::Dictionary),
            b'<' => self
                .hexadecimal_string()
                .map(|text| Object::String(text, StringFormat::Hexadecimal)),
            b'[' => self.array(depth).map(Object::Array),
            _ => self.word(),
        }
    }

    /// `true`, `false`, `null` — e qualquer outra palavra, que vale por `null`: a que encerra
    /// o objeto quer dizer que falta um valor aqui, ou que algo não se fechou.
    fn word(&mut self) -> Parsed<Object> {
        let length = self.rest().iter().take_while(|&&byte| is_regular(byte)).count();
        let word = self.rest().get(..length).unwrap_or_default();
        match word {
            b"" | b"obj" | b"endobj" | b"stream" | b"endstream" | b"trailer" | b"xref" | b"startxref" => {
                return Err(Unparsable);
            }
            _ => self.at += length,
        }
        Ok(match word {
            b"true" => Object::Boolean(true),
            b"false" => Object::Boolean(false),
            _ => Object::Null,
        })
    }

    fn array(&mut self, depth: usize) -> Parsed<Vec<Object>> {
        let depth = self.deeper(depth)?;
        self.at += 1;
        let mut items = Vec::new();
        while !self.keyword(b"]") {
            self.take_room(ITEM_BYTES)?;
            items.push(self.value(depth)?);
        }
        Ok(items)
    }

    fn dictionary_body(&mut self, depth: usize) -> Parsed<Dictionary> {
        let depth = self.deeper(depth)?;
        self.at += 2;
        let mut dict = Dictionary::new();
        while !self.keyword(b">>") {
            self.take_room(ENTRY_BYTES)?;
            if self.peek() != Some(b'/') {
                // Fora do lugar de uma chave: há produtor que deixa um valor sobrando.
                self.value(depth)?;
                continue;
            }
            let key = self.name()?;
            self.skip_space();
            let value = if self.rest().starts_with(b">>") {
                Object::Null
            } else {
                self.value(depth)?
            };
            dict.set(key, value);
        }
        Ok(dict)
    }

    fn name(&mut self) -> Parsed<Vec<u8>> {
        self.at += 1;
        let length = self.rest().iter().take_while(|&&byte| is_regular(byte)).count();
        let raw = self.rest().get(..length).unwrap_or_default();
        self.at += length;
        self.take_room(length)?;
        if !raw.contains(&b'#') {
            return Ok(raw.to_vec());
        }
        let mut name = Vec::with_capacity(length);
        let mut rest = raw;
        while let Some((&byte, after)) = rest.split_first() {
            let escaped = match (byte, after) {
                (b'#', [high, low, after @ ..]) => {
                    hex_digit(*high).zip(hex_digit(*low)).map(|(h, l)| (h * 16 + l, after))
                }
                _ => None,
            };
            let (byte, after) = escaped.unwrap_or((byte, after));
            name.push(byte);
            rest = after;
        }
        Ok(name)
    }

    fn literal_string(&mut self) -> Parsed<Vec<u8>> {
        self.at += 1;
        let mut text = Vec::new();
        let mut open = 1_usize;
        loop {
            // O trecho comum vai de uma vez; só estes bytes querem dizer outra coisa.
            let plain = self
                .rest()
                .iter()
                .position(|byte| matches!(byte, b'(' | b')' | b'\\' | b'\r'))
                .ok_or(Unparsable)?;
            self.take_room(plain + 1)?;
            text.extend_from_slice(self.rest().get(..plain).unwrap_or_default());
            self.at += plain;
            match self.next().ok_or(Unparsable)? {
                b'\\' => self.escape(&mut text)?,
                b'\r' => {
                    self.eat(b"\n");
                    text.push(b'\n');
                }
                b'(' => {
                    open += 1;
                    text.push(b'(');
                }
                _ => {
                    open -= 1;
                    if open == 0 {
                        return Ok(text);
                    }
                    text.push(b')');
                }
            }
        }
    }

    /// O que a barra invertida introduz (PDF 32000-1, tabela 3).
    fn escape(&mut self, text: &mut Vec<u8>) -> Parsed<()> {
        let byte = self.next().ok_or(Unparsable)?;
        match byte {
            b'n' => text.push(b'\n'),
            b'r' => text.push(b'\r'),
            b't' => text.push(b'\t'),
            b'b' => text.push(0x08),
            b'f' => text.push(0x0C),
            b'\r' => {
                self.eat(b"\n");
            }
            b'\n' => {}
            b'0'..=b'7' => {
                let mut value = u16::from(byte - b'0');
                for _ in 0..2 {
                    let Some(digit @ b'0'..=b'7') = self.peek() else {
                        break;
                    };
                    self.at += 1;
                    value = value * 8 + u16::from(digit - b'0');
                }
                // O que passa de um byte se descarta, como manda a especificação.
                let [_, low] = value.to_be_bytes();
                text.push(low);
            }
            other => text.push(other),
        }
        Ok(())
    }

    fn hexadecimal_string(&mut self) -> Parsed<Vec<u8>> {
        self.at += 1;
        let length = self.rest().iter().position(|&byte| byte == b'>').ok_or(Unparsable)?;
        let digits = self.rest().get(..length).unwrap_or_default();
        self.at += length + 1;
        self.take_room(length / 2 + 1)?;
        let mut text = Vec::with_capacity(length / 2 + 1);
        let mut high = None;
        for digit in digits.iter().copied().filter_map(hex_digit) {
            match high.take() {
                Some(high) => text.push(high * 16 + digit),
                None => high = Some(digit),
            }
        }
        text.extend(high.map(|high| high * 16));
        Ok(text)
    }

    /// Um número ou uma referência (`7 0 R`), que começa por dois deles.
    fn number_or_reference(&mut self) -> Object {
        let start = self.at;
        if let Some(number) = self.unsigned().and_then(|number| u32::try_from(number).ok()) {
            let after_number = self.at;
            self.skip_space();
            if self.at > after_number
                && let Some(generation) = self.unsigned().and_then(|generation| u16::try_from(generation).ok())
            {
                self.skip_space();
                if self.eat(b"R") {
                    return Object::Reference((number, generation));
                }
            }
        }
        self.at = start;
        self.signed_number()
    }

    fn signed_number(&mut self) -> Object {
        let length = self
            .rest()
            .iter()
            .take_while(|byte| matches!(byte, b'0'..=b'9' | b'+' | b'-' | b'.'))
            .count();
        let text = self.rest().get(..length).unwrap_or_default();
        self.at += length;
        let text = std::str::from_utf8(text).unwrap_or_default();
        if let Ok(integer) = text.parse() {
            return Object::Integer(integer);
        }
        // Um sinal perdido no meio do número não o parte em dois: `0.00-41` é `0.0041`.
        let (sign, digits) = text.split_at_checked(1).unwrap_or_default();
        let real = format!("{sign}{}", digits.replace(['+', '-'], "")).parse();
        real.map_or(Object::Integer(0), Object::Real)
    }

    /// Os dígitos que vêm a seguir, sem pular nada; `None` se não há, ou se são demais.
    fn unsigned(&mut self) -> Option<u64> {
        let start = self.at;
        let mut value = 0_u64;
        while let Some(digit @ b'0'..=b'9') = self.peek() {
            self.at += 1;
            value = value.checked_mul(10)?.checked_add(u64::from(digit - b'0'))?;
        }
        (self.at > start).then_some(value)
    }

    fn take_room(&mut self, amount: usize) -> Parsed<()> {
        let left = self.room.checked_sub(amount);
        self.is_oversized |= left.is_none();
        self.room = left.ok_or(Unparsable)?;
        Ok(())
    }

    fn deeper(&mut self, depth: usize) -> Parsed<usize> {
        self.is_oversized |= depth == 0;
        depth.checked_sub(1).ok_or(Unparsable)
    }

    fn rest(&self) -> &'a [u8] {
        self.bytes.get(self.at..).unwrap_or_default()
    }

    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.at).copied()
    }

    fn next(&mut self) -> Option<u8> {
        let byte = self.peek()?;
        self.at += 1;
        Some(byte)
    }

    fn eat(&mut self, expected: &[u8]) -> bool {
        let found = self.rest().starts_with(expected);
        if found {
            self.at += expected.len();
        }
        found
    }
}

fn hex_digit(byte: u8) -> Option<u8> {
    char::from(byte).to_digit(16).and_then(|digit| u8::try_from(digit).ok())
}

/// O espaço em branco do PDF (PDF 32000-1 §7.2.2).
pub const fn is_whitespace(byte: u8) -> bool {
    matches!(byte, 0x00 | b'\t' | b'\n' | 0x0C | b'\r' | b' ')
}

const fn is_line_end(byte: u8) -> bool {
    matches!(byte, b'\r' | b'\n')
}

/// Se `byte` faz parte de uma palavra: nem espaço nem delimitador.
pub const fn is_regular(byte: u8) -> bool {
    !is_whitespace(byte)
        && !matches!(
            byte,
            b'(' | b')' | b'<' | b'>' | b'[' | b']' | b'{' | b'}' | b'/' | b'%'
        )
}

#[cfg(test)]
mod tests {
    use lopdf::{Object, StringFormat, dictionary};

    use super::{ITEM_BYTES, MAX_DEPTH, MAX_OBJECT_BYTES, Parser};

    fn parse(text: &[u8]) -> Option<Object> {
        Parser::new(text, 0).object().ok()
    }

    #[test]
    fn numbers_and_references() {
        assert_eq!(parse(b"42"), Some(Object::Integer(42)));
        assert_eq!(parse(b"-7 0 R"), Some(Object::Integer(-7)));
        assert_eq!(parse(b"+3.5"), Some(Object::Real(3.5)));
        assert_eq!(parse(b".5"), Some(Object::Real(0.5)));
        assert_eq!(parse(b"0.00-25"), Some(Object::Real(0.0025)));
        assert_eq!(parse(b"12 0 R"), Some(Object::Reference((12, 0))));
        assert_eq!(parse(b"12 % a\n 3\nR"), Some(Object::Reference((12, 3))));
        assert_eq!(parse(b"-"), Some(Object::Integer(0)));
        assert_eq!(
            parse(b"[1 2 3 0 R]"),
            Some(Object::Array(vec![1.into(), 2.into(), Object::Reference((3, 0))]))
        );
        assert_eq!(
            parse(b"[99999999999 0 R]").and_then(|array| array.as_array().ok().map(Vec::len)),
            Some(3)
        );
    }

    #[test]
    fn strings_in_both_forms() {
        for (written, read) in [
            (b"(a(b)c)".as_slice(), b"a(b)c".as_slice()),
            (b"(\\(\\101\\7\\n\\q\\\\)", b"(A\x07\nq\\"),
            (b"(um\\\r\ndois\r\ntres)", b"umdois\ntres"),
            (b"(\\777)", &[0xFF]),
        ] {
            assert_eq!(
                parse(written),
                Some(Object::String(read.to_vec(), StringFormat::Literal))
            );
        }
        assert_eq!(
            parse(b"<48 6F\n6c6>"),
            Some(Object::String(b"Hol`".to_vec(), StringFormat::Hexadecimal))
        );
        assert_eq!(parse(b"(nunca fecha"), None);
        assert_eq!(parse(b"<48"), None);
    }

    #[test]
    fn names_keep_an_escape_that_is_not_one() {
        assert_eq!(parse(b"/A#20B"), Some(Object::Name(b"A B".to_vec())));
        assert_eq!(parse(b"/A#ZZ#4"), Some(Object::Name(b"A#ZZ#4".to_vec())));
    }

    #[test]
    fn dictionaries_survive_what_real_files_do_to_them() {
        assert_eq!(
            parse(b"<</A 1/B<</C/D>> % fim\n /E>>"),
            Some(Object::Dictionary(dictionary! {
                "A" => 1,
                "B" => dictionary! { "C" => "D" },
                "E" => Object::Null,
            }))
        );
        assert_eq!(
            parse(b"<<1 /A 2>>"),
            Some(Object::Dictionary(dictionary! { "A" => 2 })),
            "valor sobrando antes da chave"
        );
        assert_eq!(parse(b"<</A 1 endobj"), None);
        assert_eq!(parse(b"[1 2 endobj"), None);
    }

    #[test]
    fn an_indirect_object_says_where_its_content_starts() {
        let bytes = b" 7 0 obj <</Length 3>> stream \r\nabc\nendstream endobj";
        let object = Parser::new(bytes, 0).indirect().ok();
        let start = object.as_ref().and_then(|object| object.stream_start);
        assert_eq!(object.map(|object| object.id), Some((7, 0)));
        assert!(start.is_some_and(|start| bytes.get(start..).is_some_and(|rest| rest.starts_with(b"abc"))));
        let plain = Parser::new(b"7 0 obj<<>>endobj", 0).indirect().ok();
        assert!(plain.is_some_and(|object| object.stream_start.is_none()));
        assert!(Parser::new(b"7 obj 1", 0).indirect().is_err());
    }

    #[test]
    fn an_object_that_is_only_a_word_is_not_null() {
        let object = |text: &[u8]| Parser::new(text, 0).indirect().ok().map(|found| found.object);
        assert_eq!(object(b"7 0 obj null endobj"), Some(Object::Null));
        assert_eq!(object(b"7 0 obj\nendobj"), Some(Object::Null), "objeto vazio");
        assert_eq!(
            object(b"7 0 obj type/Filespec>> endobj"),
            None,
            "o resto de um dicionário"
        );
        assert_eq!(object(b"7 0 object"), None);
    }

    #[test]
    fn nesting_and_size_have_a_ceiling() {
        let nested = |depth: usize| [b"[".repeat(depth), b"]".repeat(depth)].concat();
        assert!(parse(&nested(MAX_DEPTH)).is_some());
        assert!(parse(&nested(MAX_DEPTH + 1)).is_none());
        let list = |items: usize| [&b"["[..], &b"0 ".repeat(items), b"]"].concat();
        assert!(parse(&list(100_000)).is_some());
        let too_long = list(MAX_OBJECT_BYTES / ITEM_BYTES + 1);
        let mut parser = Parser::new(&too_long, 0);
        assert!(parser.object().is_err() && parser.is_oversized());
    }
}
