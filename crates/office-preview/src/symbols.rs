//! As fontes de símbolos dos editores, traduzidas para Unicode.
//!
//! Numa fonte como a `Wingdings`, a letra `þ` desenha uma caixa marcada. O arquivo guarda o
//! código da letra, e quem não aplica a fonte lê a letra — ou nada. Formulário e minuta
//! usam esses símbolos para dizer qual opção vale, então os de sentido próprio são
//! traduzidos aqui, e o que não tem equivalente seguro é avisado, não trocado por outro.

use crate::sink::first_chars;

/// Uma fonte cujos caracteres são desenhos.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SymbolFont {
    /// `Wingdings`.
    Wingdings,
    /// `Wingdings 2`.
    Wingdings2,
    /// `Wingdings 3`: só setas e triângulos.
    Wingdings3,
    /// `Webdings`.
    Webdings,
    /// `Symbol`: letras gregas e sinais de matemática.
    Symbol,
}

impl SymbolFont {
    /// A fonte de símbolos de nome `name`; `None` para fonte de texto.
    pub fn from_name(name: &str) -> Option<Self> {
        match name.trim().to_ascii_lowercase().as_str() {
            "wingdings" => Some(Self::Wingdings),
            "wingdings 2" => Some(Self::Wingdings2),
            "wingdings 3" => Some(Self::Wingdings3),
            "webdings" => Some(Self::Webdings),
            "symbol" => Some(Self::Symbol),
            _ => None,
        }
    }

    /// O símbolo que a fonte desenha para `c`; `None` quando ele não é conhecido. Os
    /// arquivos gravam o código tanto direto (`0xFE`) quanto na área de uso privado
    /// (`0xF0FE`).
    pub fn symbol(self, c: char) -> Option<char> {
        let code = match u32::from(c) {
            code @ 0xF000..=0xF0FF => code - 0xF000,
            code => code,
        };
        let code = u8::try_from(code).ok()?;
        if matches!(code, b' ' | 0xA0) {
            return Some(' ');
        }
        let table = match self {
            Self::Wingdings => WINGDINGS,
            Self::Wingdings2 => WINGDINGS_2,
            Self::Wingdings3 => &[],
            Self::Webdings => WEBDINGS,
            Self::Symbol => return symbol(code),
        };
        table
            .iter()
            .find(|(known, _)| *known == code)
            .map(|(_, symbol)| *symbol)
    }
}

/// Se `c` é da área de uso privado do Unicode, onde só a fonte sabe o desenho.
pub fn is_private(c: char) -> bool {
    ('\u{e000}'..='\u{f8ff}').contains(&c)
}

const WINGDINGS: &[(u8, char)] = &[
    (0x21, '✏'),
    (0x22, '✂'),
    (0x28, '☎'),
    (0x29, '✆'),
    (0x2A, '✉'),
    (0x36, '⌛'),
    (0x3F, '✍'),
    (0x41, '✌'),
    (0x45, '☜'),
    (0x46, '☞'),
    (0x47, '☝'),
    (0x48, '☟'),
    (0x4A, '☺'),
    (0x4C, '☹'),
    (0x52, '☼'),
    (0x54, '❄'),
    (0x58, '✠'),
    (0x59, '✡'),
    (0x5D, '☸'),
    (0x6C, '●'),
    (0x6D, '❍'),
    (0x6E, '■'),
    (0x6F, '☐'),
    (0x70, '❐'),
    (0x71, '❑'),
    (0x72, '❒'),
    (0x75, '◆'),
    (0x76, '❖'),
    (0x78, '☒'),
    (0x80, '⓪'),
    (0x81, '①'),
    (0x82, '②'),
    (0x83, '③'),
    (0x84, '④'),
    (0x85, '⑤'),
    (0x86, '⑥'),
    (0x87, '⑦'),
    (0x88, '⑧'),
    (0x89, '⑨'),
    (0x8A, '⑩'),
    (0x8B, '⓿'),
    (0x8C, '❶'),
    (0x8D, '❷'),
    (0x8E, '❸'),
    (0x8F, '❹'),
    (0x90, '❺'),
    (0x91, '❻'),
    (0x92, '❼'),
    (0x93, '❽'),
    (0x94, '❾'),
    (0x95, '❿'),
    (0x9E, '·'),
    (0x9F, '•'),
    (0xA1, '○'),
    (0xA7, '▪'),
    (0xA8, '☐'),
    (0xAB, '★'),
    (0xD8, '➢'),
    (0xDF, '←'),
    (0xE0, '→'),
    (0xE1, '↑'),
    (0xE2, '↓'),
    (0xE8, '➔'),
    (0xEF, '⇦'),
    (0xF0, '⇨'),
    (0xF1, '⇧'),
    (0xF2, '⇩'),
    (0xFB, '✗'),
    (0xFC, '✓'),
    (0xFD, '☒'),
    (0xFE, '☑'),
];

const WINGDINGS_2: &[(u8, char)] = &[
    (0x2A, '☐'),
    (0x4F, '✗'),
    (0x50, '✓'),
    (0x51, '☒'),
    (0x52, '☑'),
    (0x53, '☒'),
    (0x54, '☒'),
    (0xA3, '☐'),
];

const WEBDINGS: &[(u8, char)] = &[(0x61, '✓'), (0x63, '☐'), (0x67, '■'), (0x6E, '●'), (0x72, '✗')];

/// A codificação da fonte `Symbol`: os códigos que coincidem com o ASCII e, fora deles, a
/// tabela da fonte.
fn symbol(code: u8) -> Option<char> {
    /// Os códigos de `0x41` a `0x5A`.
    const UPPER: &str = "ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖ";
    /// Os códigos de `0x61` a `0x7A`.
    const LOWER: &str = "αβχδεφγηιϕκλμνοπθρστυϖωξψζ";
    /// Os códigos de `0xA1` a `0xE5`; o espaço marca o que não tem equivalente.
    const HIGH: &str = "ϒ′≤⁄∞ƒ♣♦♥♠↔←↑→↓°±″≥×∝∂•÷≠≡≈…  ↵ℵℑℜ℘⊗⊕∅∩∪⊃⊇⊄⊂⊆∈∉∠∇®©™∏√⋅¬∧∨⇔⇐⇑⇒⇓◊〈®©™∑";
    let from = |table: &str, first: u8| table.chars().nth(usize::from(code.checked_sub(first)?));
    match code {
        0x22 => Some('∀'),
        0x24 => Some('∃'),
        0x27 => Some('∋'),
        0x2A => Some('∗'),
        0x2D => Some('−'),
        0x40 => Some('≅'),
        0x5C => Some('∴'),
        0x5E => Some('⊥'),
        0x7E => Some('∼'),
        0x41..=0x5A => from(UPPER, 0x41),
        0x61..=0x7A => from(LOWER, 0x61),
        0xA1..=0xE5 => from(HIGH, 0xA1).filter(|symbol| *symbol != ' '),
        0xF2 => Some('∫'),
        0x20..=0x7D => Some(char::from(code)).filter(|c| *c != '`'),
        _ => None,
    }
}

/// O desenho de um marcador de lista sem número, na fonte `font`. O glifo que só ela desenha
/// vira o ponto comum: num marcador, a forma não diz nada.
pub fn bullet(text: &str, font: Option<SymbolFont>) -> String {
    let Some(first) = text.chars().next() else {
        return String::new();
    };
    match font.map(|font| font.symbol(first)) {
        Some(Some(symbol)) => symbol.to_string(),
        None if !is_private(first) => first_chars(text, 4).to_owned(),
        _ => "•".to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::SymbolFont;

    #[test]
    fn check_boxes_read_the_same_in_both_code_ranges() {
        let wingdings = SymbolFont::Wingdings;
        assert_eq!(wingdings.symbol('\u{F0FE}'), Some('☑'));
        assert_eq!(wingdings.symbol('þ'), Some('☑'));
        assert_eq!(wingdings.symbol('\u{F0A8}'), Some('☐'));
        assert_eq!(SymbolFont::Wingdings2.symbol('R'), Some('☑'));
        assert_eq!(SymbolFont::Wingdings2.symbol('£'), Some('☐'));
        assert_eq!(SymbolFont::Webdings.symbol('a'), Some('✓'));
    }

    #[test]
    fn the_symbol_font_follows_its_own_encoding() {
        let symbol = SymbolFont::Symbol;
        assert_eq!(symbol.symbol('a'), Some('α'));
        assert_eq!(symbol.symbol('z'), Some('ζ'));
        assert_eq!(symbol.symbol('W'), Some('Ω'));
        assert_eq!(symbol.symbol('\u{F0B7}'), Some('•'));
        assert_eq!(symbol.symbol('\u{F0B3}'), Some('≥'));
        assert_eq!(symbol.symbol('\u{F0D5}'), Some('∏'));
        assert_eq!(symbol.symbol('\u{F0E5}'), Some('∑'));
        assert_eq!(symbol.symbol('5'), Some('5'));
    }

    #[test]
    fn an_unknown_drawing_is_not_replaced_by_another() {
        assert_eq!(SymbolFont::Wingdings.symbol('\u{F07A}'), None);
        assert_eq!(SymbolFont::Wingdings3.symbol('a'), None);
        assert_eq!(SymbolFont::Symbol.symbol('中'), None);
        assert_eq!(SymbolFont::from_name("Arial"), None);
        assert_eq!(SymbolFont::from_name(" Wingdings 2"), Some(SymbolFont::Wingdings2));
    }
}
