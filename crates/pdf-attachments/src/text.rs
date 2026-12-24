//! Os textos que o PDF guarda — nome, descrição — decodificados para exibição.

use lopdf::{Document, Object};

/// O caractere que abre e fecha a marca de idioma dentro de um texto do PDF.
const LANGUAGE_ESCAPE: char = '\u{1B}';

/// O maior código de idioma entre os dois escapes: idioma e país, com ou sem hífen.
const MAX_LANGUAGE_CHARS: usize = 5;

/// O texto de um objeto string do PDF, decodificado e limpo para exibição, ou `None` se o
/// objeto não for string ou o texto ficar vazio.
///
/// A limpeza é a de [`clean`]: o texto é do autor do PDF, e uma quebra de linha ou um
/// `U+202E` (que inverte a direção do texto e faz `fdp.exe` parecer `exe.pdf`) no nome
/// enganaria quem o lê.
pub fn display_text(document: &Document, object: &Object) -> Option<String> {
    let object = document.dereference(object).ok()?.1;
    let cleaned = clean(&without_language_marks(&decode(object)?));
    (!cleaned.is_empty()).then_some(cleaned)
}

/// Decodifica a "text string" do PDF (PDF 32000-1 §7.9.2.2): UTF-16BE ou UTF-8 com BOM, ou
/// `PDFDocEncoding` sem ele.
///
/// Dois desvios comuns também se leem, porque a leitura estrita deles é ilegível e nunca é
/// o que o produtor quis: UTF-16LE com BOM, e UTF-8 sem BOM — bytes que formam UTF-8 com
/// acento quase nunca são texto em `PDFDocEncoding`. O que nenhuma das formas aceita cai
/// para a leitura com substituição: um nome meio legível ainda identifica o arquivo melhor
/// que nome nenhum.
fn decode(object: &Object) -> Option<String> {
    let bytes = object.as_str().ok()?;
    Some(match bytes {
        [0xFE, 0xFF, rest @ ..] => decode_utf16(rest, u16::from_be_bytes),
        [0xFF, 0xFE, rest @ ..] => decode_utf16(rest, u16::from_le_bytes),
        [0xEF, 0xBB, 0xBF, rest @ ..] => String::from_utf8_lossy(rest).into_owned(),
        _ => match std::str::from_utf8(bytes) {
            Ok(text) if !text.is_ascii() => text.to_owned(),
            _ => lopdf::decode_text_string(object).unwrap_or_else(|_| String::from_utf8_lossy(bytes).into_owned()),
        },
    })
}

/// UTF-16 na ordem de bytes de `unit`, com `U+FFFD` no lugar de substituto sem par; o byte
/// que sobra no fim não forma unidade e é ignorado.
fn decode_utf16(bytes: &[u8], unit: fn([u8; 2]) -> u16) -> String {
    let (pairs, _) = bytes.as_chunks::<2>();
    char::decode_utf16(pairs.iter().copied().map(unit))
        .map(|decoded| decoded.unwrap_or(char::REPLACEMENT_CHARACTER))
        .collect()
}

/// `text` sem as marcas de idioma (`ESC pt BR ESC`), que não são parte do que se lê.
fn without_language_marks(text: &str) -> String {
    let mut output = String::with_capacity(text.len());
    let mut rest = text;
    while let Some((before, after)) = rest.split_once(LANGUAGE_ESCAPE) {
        output.push_str(before);
        rest = match after.split_once(LANGUAGE_ESCAPE) {
            Some((code, tail)) if is_language_code(code) => tail,
            _ => after,
        };
    }
    output.push_str(rest);
    output
}

fn is_language_code(text: &str) -> bool {
    (2..=MAX_LANGUAGE_CHARS).contains(&text.len()) && text.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

/// `text` como se mostra numa linha: sem os caracteres que não se veem, e com qualquer
/// sequência de espaço — inclusive tabulação, quebra de linha e os espaços largos do
/// Unicode — reduzida a um espaço comum.
///
/// O enchimento de espaços empurraria a extensão para fora da lista, e o caractere
/// invisível faria dois nomes iguais aos olhos serem arquivos diferentes.
pub fn clean(text: &str) -> String {
    let mut output = String::with_capacity(text.len());
    for word in text.split(is_blank) {
        let before = output.len();
        output.extend(word.chars().filter(|&c| !is_invisible(c)));
        if output.len() > before && before > 0 {
            output.insert(before, ' ');
        }
    }
    output
}

/// Se `c` se vê como espaço: os do Unicode e o `U+2800`, o braille sem ponto nenhum.
const fn is_blank(c: char) -> bool {
    c.is_whitespace() || c == '\u{2800}'
}

/// Se `c` não se vê, ou só muda como o texto vizinho é exibido: controles, marcas de
/// direção, e os que o Unicode manda ignorar na exibição (`Default_Ignorable_Code_Point`).
const fn is_invisible(c: char) -> bool {
    c.is_control()
        || matches!(c,
            '\u{00AD}'
            | '\u{034F}'
            | '\u{061C}'
            | '\u{115F}'..='\u{1160}'
            | '\u{17B4}'..='\u{17B5}'
            | '\u{180B}'..='\u{180F}'
            | '\u{200B}'..='\u{200F}'
            | '\u{202A}'..='\u{202E}'
            | '\u{2060}'..='\u{206F}'
            | '\u{3164}'
            | '\u{FE00}'..='\u{FE0F}'
            | '\u{FEFF}'
            | '\u{FFA0}'
            | '\u{FFF0}'..='\u{FFFB}'
            | '\u{1BCA0}'..='\u{1BCA3}'
            | '\u{1D173}'..='\u{1D17A}'
            | '\u{E0000}'..='\u{E0FFF}')
}

#[cfg(test)]
mod tests {
    use lopdf::{Document, Object, StringFormat};

    use super::display_text;

    fn display(bytes: &[u8]) -> Option<String> {
        display_text(&Document::new(), &Object::String(bytes.to_vec(), StringFormat::Literal))
    }

    fn utf16(bom: [u8; 2], text: &str, bytes: fn(u16) -> [u8; 2]) -> Vec<u8> {
        bom.into_iter().chain(text.encode_utf16().flat_map(bytes)).collect()
    }

    #[test]
    fn utf16_is_decoded_in_both_byte_orders() {
        let big = utf16([0xFE, 0xFF], "relatório 😀.pdf", u16::to_be_bytes);
        let little = utf16([0xFF, 0xFE], "relatório 😀.pdf", u16::to_le_bytes);
        assert_eq!(display(&big).as_deref(), Some("relatório 😀.pdf"));
        assert_eq!(display(&little).as_deref(), Some("relatório 😀.pdf"));
    }

    #[test]
    fn a_broken_surrogate_loses_one_character_and_not_the_name() {
        let bytes = [0xFE, 0xFF, 0x00, b'a', 0xD8, 0x3D, 0x00, b'b', 0x00];
        assert_eq!(display(&bytes).as_deref(), Some("a\u{FFFD}b"));
    }

    #[test]
    fn utf8_is_read_with_and_without_the_mark() {
        assert_eq!(display("\u{FEFF}ação.txt".as_bytes()).as_deref(), Some("ação.txt"));
        assert_eq!(display("ação.txt".as_bytes()).as_deref(), Some("ação.txt"));
        assert_eq!(
            display(b"a\xE7\xE3o.txt").as_deref(),
            Some("ação.txt"),
            "PDFDocEncoding"
        );
    }

    #[test]
    fn language_marks_are_not_text() {
        let marked = utf16(
            [0xFE, 0xFF],
            "\u{1B}ptBR\u{1B}relatório\u{1B}en\u{1B}.pdf",
            u16::to_be_bytes,
        );
        assert_eq!(display(&marked).as_deref(), Some("relatório.pdf"));
        let unpaired = utf16([0xFE, 0xFF], "a\u{1B}b.txt", u16::to_be_bytes);
        assert_eq!(display(&unpaired).as_deref(), Some("ab.txt"));
    }

    #[test]
    fn invisible_characters_leave_and_blanks_become_one_space() {
        let name = "fatura\u{202E}fdp.exe\n";
        assert_eq!(
            display(format!("\u{FEFF}{name}").as_bytes()).as_deref(),
            Some("faturafdp.exe")
        );
        assert_eq!(
            display("linha um\r\nlinha\u{A0}\u{2800} \u{200B} dois".as_bytes()).as_deref(),
            Some("linha um linha dois")
        );
    }

    #[test]
    fn blank_text_and_non_strings_are_none() {
        assert_eq!(display(b"  \t "), None);
        assert_eq!(display("\u{200B}\u{3164}".as_bytes()), None);
        assert_eq!(display_text(&Document::new(), &Object::Integer(3)), None);
    }

    #[test]
    fn undecodable_utf8_falls_back_to_lossy_reading() {
        let bytes = [0xEF, 0xBB, 0xBF, b'a', 0xFF, b'b'];
        assert_eq!(display(&bytes).as_deref(), Some("a\u{FFFD}b"));
    }
}
