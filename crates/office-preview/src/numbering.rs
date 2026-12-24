//! Os formatos de número dos marcadores de lista e das notas, comuns ao `.docx` e ao `.odt`.
//!
//! Quem lê cita o número que vê, então aqui não há formato "parecido": o que não se sabe
//! escrever como o editor escreveria devolve `None`, e o item sai sem número, com aviso.

use crate::MarkerGap;

/// Como um contador é escrito.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum NumberFormat {
    /// `1, 2, 3`.
    #[default]
    Decimal,
    /// `01, 02, 03`: com zeros à esquerda até esta largura.
    Padded(usize),
    /// `a, b, c … z, aa, bb, cc`: depois do `z`, a letra se repete.
    LowerLetter,
    /// `A, B, C … Z, AA, BB, CC`.
    UpperLetter,
    /// `a, b, c … z, aa, ab, ac`: depois do `z`, como as colunas de uma planilha.
    LowerLetterSeries,
    /// `A, B, C … Z, AA, AB, AC`.
    UpperLetterSeries,
    /// `i, ii, iii`.
    LowerRoman,
    /// `I, II, III`.
    UpperRoman,
    /// `1º, 2º, 3º`, na língua do texto.
    Ordinal,
    /// `Primeiro, Segundo`, na língua do texto.
    OrdinalText,
    /// `Um, Dois, Três`, na língua do texto.
    CardinalText,
    /// `*, †, ‡, §, **`, o dos rodapés.
    Chicago,
    /// Marcador gráfico, sem número.
    Bullet,
    /// Nenhum número: só o texto que o cerca.
    None,
    /// Um formato que a prévia não sabe escrever.
    Unknown,
}

impl NumberFormat {
    /// O formato do `w:numFmt` do Word. O personalizado (`custom`) traz o molde em `pattern`.
    pub fn from_word(value: &str, pattern: Option<&str>) -> Self {
        match value {
            "decimal" | "decimalHalfWidth" => Self::Decimal,
            "decimalZero" => Self::Padded(2),
            "lowerLetter" => Self::LowerLetter,
            "upperLetter" => Self::UpperLetter,
            "lowerRoman" => Self::LowerRoman,
            "upperRoman" => Self::UpperRoman,
            "ordinal" => Self::Ordinal,
            "ordinalText" => Self::OrdinalText,
            "cardinalText" => Self::CardinalText,
            "chicago" => Self::Chicago,
            "bullet" => Self::Bullet,
            "none" => Self::None,
            "custom" => pattern.map_or(Self::Unknown, Self::from_pattern),
            _ => Self::Unknown,
        }
    }

    /// O formato do `style:num-format` do ODF; o vazio é lista sem número. `repeat_letters`
    /// é o `style:num-letter-sync`, que decide o que vem depois do `z`.
    pub fn from_odf(value: &str, repeat_letters: bool) -> Self {
        match (value, repeat_letters) {
            ("1", _) => Self::Decimal,
            ("a", false) => Self::LowerLetterSeries,
            ("a", true) => Self::LowerLetter,
            ("A", false) => Self::UpperLetterSeries,
            ("A", true) => Self::UpperLetter,
            ("i", _) => Self::LowerRoman,
            ("I", _) => Self::UpperRoman,
            ("", _) => Self::None,
            _ => Self::from_pattern(value),
        }
    }

    /// O formato dado por exemplo (`001, 002, 003, ...`): só os de zeros à esquerda.
    fn from_pattern(pattern: &str) -> Self {
        let first = pattern.split(',').next().unwrap_or_default().trim();
        match first.strip_suffix('1') {
            Some("") if pattern.contains(',') => Self::Decimal,
            Some(zeros) if !zeros.is_empty() && zeros.len() < 10 && zeros.chars().all(|c| c == '0') => {
                Self::Padded(first.len())
            }
            _ => Self::Unknown,
        }
    }

    /// O formato em que o contador deste nível aparece no marcador de outro. Na numeração
    /// jurídica (`is_legal`), os níveis citados saem em algarismos arábicos: `Art. II` dá
    /// `2.1`. O de zeros à esquerda já é arábico, e continua (`Seção 1.01`).
    pub const fn legal(self, is_legal: bool) -> Self {
        match self {
            Self::Padded(_) | Self::Bullet | Self::None | Self::Unknown => self,
            _ if is_legal => Self::Decimal,
            _ => self,
        }
    }

    /// O contador `n` escrito neste formato; `None` quando não dá para saber como o editor o
    /// escreveria. `language` é a língua do texto (`pt-BR`), que decide os ordinais e os
    /// números por extenso.
    pub fn render(self, n: u32, language: Option<&str>) -> Option<String> {
        match self {
            Self::Decimal => Some(n.to_string()),
            Self::Padded(width) => Some(format!("{n:0width$}")),
            Self::LowerLetter => repeated_letter(n),
            Self::UpperLetter => repeated_letter(n).map(|text| text.to_uppercase()),
            Self::LowerLetterSeries => letter_series(n),
            Self::UpperLetterSeries => letter_series(n).map(|text| text.to_uppercase()),
            Self::LowerRoman => roman(n).map(|text| text.to_lowercase()),
            Self::UpperRoman => roman(n),
            Self::Ordinal => ordinal(n, language?),
            Self::OrdinalText => in_words(n, language?, &ORDINALS),
            Self::CardinalText => in_words(n, language?, &CARDINALS),
            Self::Chicago => chicago(n),
            Self::None => Some(String::new()),
            Self::Bullet | Self::Unknown => None,
        }
    }
}

/// O resultado de numerar um item de lista.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Numbered {
    /// O marcador do item.
    Label(String, MarkerGap),
    /// O item não mostra marcador.
    Plain,
    /// O item tem marcador, mas não se sabe qual é.
    Unknown,
}

const ORDINALS: [&str; 10] = [
    "Primeiro", "Segundo", "Terceiro", "Quarto", "Quinto", "Sexto", "Sétimo", "Oitavo", "Nono", "Décimo",
];

const CARDINALS: [&str; 10] = [
    "Um", "Dois", "Três", "Quatro", "Cinco", "Seis", "Sete", "Oito", "Nove", "Dez",
];

/// A letra de `n` (1 é `a`) e quantas voltas do alfabeto vieram antes dela.
fn letter(n: u32) -> Option<(char, u32)> {
    let zero_based = n.checked_sub(1)?;
    let letter = char::from_u32(u32::from('a') + zero_based % 26)?;
    Some((letter, zero_based / 26))
}

/// `a … z`, depois `aa`, `bb`, `cc`. O Word para em 30 letras.
fn repeated_letter(n: u32) -> Option<String> {
    let (letter, turns) = letter(n)?;
    let count = usize::try_from(turns).ok()? + 1;
    (count <= 30).then(|| std::iter::repeat_n(letter, count).collect())
}

/// `a … z`, depois `aa`, `ab`, `ac`.
fn letter_series(n: u32) -> Option<String> {
    let (last, mut rest) = letter(n)?;
    let mut letters = vec![last];
    while rest > 0 {
        let (next, turns) = letter(rest)?;
        letters.push(next);
        rest = turns;
    }
    Some(letters.into_iter().rev().collect())
}

/// O numeral romano de `n`, de 1 a 3999: fora disso cada editor faz de um jeito.
fn roman(n: u32) -> Option<String> {
    const SYMBOLS: [(u32, &str); 13] = [
        (1000, "M"),
        (900, "CM"),
        (500, "D"),
        (400, "CD"),
        (100, "C"),
        (90, "XC"),
        (50, "L"),
        (40, "XL"),
        (10, "X"),
        (9, "IX"),
        (5, "V"),
        (4, "IV"),
        (1, "I"),
    ];
    if !(1..4000).contains(&n) {
        return None;
    }
    let mut rest = n;
    let mut out = String::new();
    for (value, symbol) in SYMBOLS {
        while rest >= value {
            out.push_str(symbol);
            rest -= value;
        }
    }
    Some(out)
}

fn is_language(tag: &str, language: &str) -> bool {
    tag.split(['-', '_'])
        .next()
        .is_some_and(|primary| primary.eq_ignore_ascii_case(language))
}

fn ordinal(n: u32, language: &str) -> Option<String> {
    if is_language(language, "pt") {
        return Some(format!("{n}º"));
    }
    if !is_language(language, "en") {
        return None;
    }
    let suffix = match (n % 100, n % 10) {
        (11..=13, _) => "th",
        (_, 1) => "st",
        (_, 2) => "nd",
        (_, 3) => "rd",
        _ => "th",
    };
    Some(format!("{n}{suffix}"))
}

fn in_words(n: u32, language: &str, words: &[&str]) -> Option<String> {
    if !is_language(language, "pt") {
        return None;
    }
    let index = usize::try_from(n).ok()?.checked_sub(1)?;
    words.get(index).map(|word| (*word).to_owned())
}

/// `*, †, ‡, §`, depois cada um dobrado, triplicado…
fn chicago(n: u32) -> Option<String> {
    const SYMBOLS: [char; 4] = ['*', '†', '‡', '§'];
    let index = usize::try_from(n).ok()?.checked_sub(1)?;
    let symbol = SYMBOLS.get(index % SYMBOLS.len())?;
    let count = index / SYMBOLS.len() + 1;
    (count <= 10).then(|| std::iter::repeat_n(*symbol, count).collect())
}

#[cfg(test)]
mod tests {
    use super::NumberFormat;

    fn written(format: NumberFormat, numbers: &[u32]) -> Vec<Option<String>> {
        numbers.iter().map(|n| format.render(*n, Some("pt-BR"))).collect()
    }

    fn some(texts: &[&str]) -> Vec<Option<String>> {
        texts.iter().map(|text| Some((*text).to_owned())).collect()
    }

    #[test]
    fn counters_are_written_in_each_format() {
        assert_eq!(written(NumberFormat::Decimal, &[0, 12]), some(&["0", "12"]));
        assert_eq!(written(NumberFormat::Padded(2), &[3, 100]), some(&["03", "100"]));
        assert_eq!(
            written(NumberFormat::LowerLetter, &[1, 26, 27, 28]),
            some(&["a", "z", "aa", "bb"])
        );
        assert_eq!(written(NumberFormat::UpperLetter, &[28]), some(&["BB"]));
        assert_eq!(
            written(NumberFormat::LowerLetterSeries, &[26, 27, 28, 53, 703]),
            some(&["z", "aa", "ab", "ba", "aaa"])
        );
        assert_eq!(written(NumberFormat::UpperLetterSeries, &[28]), some(&["AB"]));
        assert_eq!(written(NumberFormat::UpperRoman, &[1994]), some(&["MCMXCIV"]));
        assert_eq!(written(NumberFormat::LowerRoman, &[4]), some(&["iv"]));
        assert_eq!(written(NumberFormat::Ordinal, &[1, 10]), some(&["1º", "10º"]));
        assert_eq!(written(NumberFormat::OrdinalText, &[1]), some(&["Primeiro"]));
        assert_eq!(written(NumberFormat::CardinalText, &[3]), some(&["Três"]));
        assert_eq!(written(NumberFormat::Chicago, &[1, 2, 5]), some(&["*", "†", "**"]));
        assert_eq!(written(NumberFormat::None, &[5]), some(&[""]));
    }

    #[test]
    fn a_number_the_editor_could_write_differently_is_not_invented() {
        assert_eq!(NumberFormat::UpperRoman.render(0, None), None);
        assert_eq!(NumberFormat::UpperRoman.render(4000, None), None);
        assert_eq!(NumberFormat::LowerLetter.render(0, None), None);
        assert_eq!(NumberFormat::LowerLetter.render(781, None), None, "mais de 30 letras");
        assert_eq!(NumberFormat::OrdinalText.render(11, Some("pt-BR")), None);
        assert_eq!(NumberFormat::Unknown.render(1, Some("pt-BR")), None);
    }

    #[test]
    fn ordinals_depend_on_the_language() {
        let english = |n| NumberFormat::Ordinal.render(n, Some("en-US"));
        assert_eq!(english(1).as_deref(), Some("1st"));
        assert_eq!(english(12).as_deref(), Some("12th"));
        assert_eq!(english(23).as_deref(), Some("23rd"));
        assert_eq!(NumberFormat::Ordinal.render(1, Some("ja-JP")), None);
        assert_eq!(NumberFormat::Ordinal.render(1, None), None, "sem língua, não se sabe");
    }

    #[test]
    fn formats_are_recognized_by_their_names() {
        let word = |value, pattern| NumberFormat::from_word(value, pattern);
        assert_eq!(word("decimalZero", None), NumberFormat::Padded(2));
        assert_eq!(word("custom", Some("001, 002, 003, ...")), NumberFormat::Padded(3));
        assert_eq!(word("custom", Some("α, β, γ, ...")), NumberFormat::Unknown);
        assert_eq!(word("custom", None), NumberFormat::Unknown);
        assert_eq!(word("japaneseCounting", None), NumberFormat::Unknown);

        assert_eq!(NumberFormat::from_odf("a", true), NumberFormat::LowerLetter);
        assert_eq!(NumberFormat::from_odf("a", false), NumberFormat::LowerLetterSeries);
        assert_eq!(
            NumberFormat::from_odf("01, 02, 03, ...", false),
            NumberFormat::Padded(2)
        );
        assert_eq!(NumberFormat::from_odf("", false), NumberFormat::None);
        assert_eq!(NumberFormat::from_odf("一, 二, 三, ...", false), NumberFormat::Unknown);
    }
}
