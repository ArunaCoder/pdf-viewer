//! O nome de um anexo transformado em nome de arquivo que o Windows aceita e que não
//! escapa da pasta escolhida.
//!
//! O nome vem do autor do PDF, e é texto livre: pode ser um caminho (`/F` admite
//! `pasta/arquivo.pdf`, e há produtor que grava `C:\Users\…`), pode tentar subir de pasta
//! (`..\..\Startup\x.lnk`), pode ser um nome de dispositivo (`CON`, `nul.txt`) que o
//! Windows abre como porta em vez de arquivo. A régua aqui é a do Windows, e é aplicada
//! sempre: é o único SO em que o app roda, e um nome que passa nela passa nos outros.
//!
//! O resultado é um tipo, [`SafeFileName`], e não um texto: quem decide se um anexo pode
//! ser aberto ([`crate::kind::open_verdict`]) só aceita esse tipo, e por isso avalia
//! exatamente o nome que vai ao disco. O Windows muda o nome em silêncio quando ele termina
//! em ponto ou espaço, e um veredito sobre outro texto valeria para outro arquivo.

use std::fmt;

use crate::text::clean;

/// O nome usado quando o anexo não tem nome que se aproveite.
pub const FALLBACK_STEM: &str = "anexo";

/// O teto, em caracteres, do nome devolvido. O NTFS aceita 255 unidades UTF-16 por
/// componente; a folga deixa espaço para o sufixo ` (12)` de [`unique_file_name`] e para
/// caracteres fora do BMP, que contam duas.
const MAX_NAME_CHARS: usize = 120;

/// A maior extensão que o corte de nome longo preserva; acima disso ela não é extensão de
/// verdade, é só o fim de um nome com ponto.
const MAX_EXTENSION_CHARS: usize = 16;

/// Os nomes que o Explorer interpreta em vez de só mostrar: gravados numa pasta, mudam a
/// aparência ou o comportamento dela.
const SHELL_NAMES: &[&str] = &["desktop.ini", "autorun.inf", "thumbs.db"];

/// Um nome de arquivo que passou pela régua de [`safe_file_name`] — a única forma de obter
/// um — e que pode ser gravado como está dentro de uma pasta.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct SafeFileName(String);

impl SafeFileName {
    /// O nome, como vai ao disco.
    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// A extensão do nome, em minúsculas e sem o ponto; `None` sem extensão.
    #[must_use]
    pub fn extension(&self) -> Option<String> {
        let (_, dot_extension) = split_extension(&self.0);
        dot_extension.strip_prefix('.').map(str::to_lowercase)
    }
}

impl fmt::Display for SafeFileName {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.fmt(f)
    }
}

impl From<SafeFileName> for String {
    fn from(name: SafeFileName) -> Self {
        name.0
    }
}

/// Um nome de arquivo seguro para gravar dentro de uma pasta, a partir do nome do anexo.
///
/// Fica só o último componente do caminho — com `/` e `\` como separadores —, sem os
/// caracteres invisíveis e os que o Windows recusa, com os espaços em sequência reduzidos a
/// um, sem pontos e espaços nas pontas, sem nome de dispositivo e com tamanho limitado. Nome
/// que não sobrevive à limpeza vira [`FALLBACK_STEM`].
///
/// O corte de tamanho vem antes da última apara, porque ele pode deixar um ponto no fim. O
/// resultado é estável: passá-lo de novo por aqui não o muda.
#[must_use]
pub fn safe_file_name(raw: &str) -> SafeFileName {
    let visible = clean(raw);
    let last = visible.rsplit(['/', '\\']).next().unwrap_or(&visible);
    let replaced: String = last.chars().map(|c| if is_forbidden(c) { '_' } else { c }).collect();
    let trimmed = trim_ends(&replaced);
    let name = if is_reserved_device_name(trimmed) || is_shell_name(trimmed) {
        shorten(&format!("_{trimmed}"))
    } else {
        shorten(trimmed)
    };
    // `..` e `.` somem na apara; um nome feito só de `_` não diz nada.
    if name.chars().all(|c| c == '_') {
        return SafeFileName(FALLBACK_STEM.to_owned());
    }
    SafeFileName(name)
}

/// `name` ou, se `is_taken` o recusar, `nome (2).ext`, `nome (3).ext`… — o primeiro livre.
///
/// `is_taken` decide o que é ocupado: o app consulta a pasta de destino e os nomes que o
/// mesmo lote já usou. A comparação de maiúsculas é dele, porque é o sistema de arquivos
/// que sabe se `A.pdf` e `a.pdf` são o mesmo arquivo.
pub fn unique_file_name(name: &SafeFileName, mut is_taken: impl FnMut(&str) -> bool) -> SafeFileName {
    if !is_taken(name.as_str()) {
        return name.clone();
    }
    let (stem, dot_extension) = split_extension(name.as_str());
    (2..=u32::MAX)
        .map(|n| format!("{stem} ({n}){dot_extension}"))
        .find(|candidate| !is_taken(candidate))
        .map_or_else(|| name.clone(), SafeFileName)
}

/// O nome em radical e `.extensão` (esta com o ponto, ou vazia).
///
/// Um ponto inicial (`.bashrc`) não abre extensão, e um ponto final não a tem.
fn split_extension(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(dot) if dot > 0 && dot + 1 < name.len() => name.split_at(dot),
        _ => (name, ""),
    }
}

/// Os caracteres que o Windows não aceita em nome de arquivo.
const fn is_forbidden(c: char) -> bool {
    matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
}

/// `name` sem os pontos e espaços das pontas: os do fim o Windows descarta em silêncio, e
/// com eles a extensão muda.
fn trim_ends(name: &str) -> &str {
    name.trim_matches(|c: char| c == '.' || c.is_whitespace())
}

/// O nome cortado em [`MAX_NAME_CHARS`], preservando a extensão quando ela é curta, e
/// aparado de novo, porque o corte cai em qualquer lugar.
fn shorten(name: &str) -> String {
    if name.chars().count() <= MAX_NAME_CHARS {
        return name.to_owned();
    }
    let (stem, dot_extension) = split_extension(name);
    let extension_chars = dot_extension.chars().count();
    if extension_chars == 0 || extension_chars > MAX_EXTENSION_CHARS + 1 {
        let cut: String = name.chars().take(MAX_NAME_CHARS).collect();
        return trim_ends(&cut).to_owned();
    }
    let stem: String = stem.chars().take(MAX_NAME_CHARS - extension_chars).collect();
    format!("{}{dot_extension}", trim_ends(&stem))
}

/// Se o Windows lê `name` como dispositivo: `CON`, `PRN`, `AUX`, `NUL`, `COM0`–`COM9`,
/// `LPT0`–`LPT9` (e os sobrescritos `¹²³`), com ou sem extensão e em qualquer caixa.
fn is_reserved_device_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or(name).trim_end_matches(' ');
    let upper = stem.to_uppercase();
    if matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$") {
        return true;
    }
    let mut chars = upper.chars();
    let prefix: String = chars.by_ref().take(3).collect();
    let suffix: Vec<char> = chars.collect();
    (prefix == "COM" || prefix == "LPT")
        && matches!(suffix.as_slice(), [c] if c.is_ascii_digit() || matches!(c, '¹' | '²' | '³'))
}

/// Se `name` é um dos [`SHELL_NAMES`], em qualquer caixa.
fn is_shell_name(name: &str) -> bool {
    SHELL_NAMES.iter().any(|reserved| name.eq_ignore_ascii_case(reserved))
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;

    use super::{FALLBACK_STEM, MAX_NAME_CHARS, SafeFileName, safe_file_name, unique_file_name};

    fn safe(raw: &str) -> String {
        safe_file_name(raw).into()
    }

    fn extension(raw: &str) -> Option<String> {
        safe_file_name(raw).extension()
    }

    #[test]
    fn only_the_last_path_component_survives() {
        assert_eq!(safe("..\\..\\AppData\\Startup\\x.lnk"), "x.lnk");
        assert_eq!(safe("../../etc/passwd"), "passwd");
        assert_eq!(safe("C:\\Users\\ana\\nota fiscal.xml"), "nota fiscal.xml");
        assert_eq!(safe("pasta/sub/relatório.pdf"), "relatório.pdf");
    }

    #[test]
    fn forbidden_characters_become_underscores() {
        assert_eq!(safe("a<b>c:d\"e|f?g*h.txt"), "a_b_c_d_e_f_g_h.txt");
        assert_eq!(
            safe("nota.txt:fluxo"),
            "nota.txt_fluxo",
            "sem fluxo alternativo do NTFS"
        );
    }

    #[test]
    fn invisible_characters_are_dropped_and_blanks_collapse() {
        assert_eq!(safe("tab\there.txt"), "tab here.txt");
        assert_eq!(safe("fatura\u{202E}fdp.exe"), "faturafdp.exe");
        assert_eq!(safe("nota\u{2060}\u{00AD}\u{E0020}.pdf"), "nota.pdf");
        let padded = format!("fatura.pdf{}.exe", "\u{A0} \u{3000}".repeat(30));
        assert_eq!(safe(&padded), "fatura.pdf .exe", "o enchimento não esconde a extensão");
    }

    #[test]
    fn names_that_clean_to_nothing_fall_back() {
        for raw in [
            "",
            "..",
            ".",
            "   ",
            "...",
            "a/",
            "\\",
            "???",
            "C:\\",
            "\u{200B}\u{3164}",
        ] {
            assert_eq!(safe(raw), FALLBACK_STEM, "{raw:?}");
        }
    }

    #[test]
    fn trailing_dots_and_spaces_are_removed() {
        assert_eq!(safe("contrato.pdf. . "), "contrato.pdf");
        assert_eq!(safe(" nome.txt "), "nome.txt");
        assert_eq!(safe("nome.txt\u{A0}"), "nome.txt");
    }

    #[test]
    fn device_names_are_defused_in_any_case_and_with_extension() {
        for raw in ["CON", "con.txt", "Nul.tar.gz", "COM1", "lpt9.doc", "COM¹", "aux .txt"] {
            assert!(safe(raw).starts_with('_'), "{raw} é dispositivo");
        }
        for raw in ["CONSOLE.txt", "COM10", "LPT", "icon.png", "com.txt.bak"] {
            assert!(!safe(raw).starts_with('_'), "{raw} não é dispositivo");
        }
    }

    #[test]
    fn names_the_shell_interprets_are_defused() {
        assert_eq!(safe("Desktop.INI"), "_Desktop.INI");
        assert_eq!(safe("autorun.inf"), "_autorun.inf");
        assert_eq!(safe("meu desktop.ini"), "meu desktop.ini");
    }

    #[test]
    fn long_names_are_cut_keeping_a_short_extension() {
        let long = safe_file_name(&format!("{}.pdf", "a".repeat(400)));
        assert_eq!(long.as_str().chars().count(), MAX_NAME_CHARS);
        assert_eq!(long.extension().as_deref(), Some("pdf"));

        let odd = safe(&format!("x.{}", "b".repeat(400)));
        assert_eq!(
            odd.chars().count(),
            MAX_NAME_CHARS,
            "a \"extensão\" longa não é preservada"
        );
    }

    /// Onde quer que o corte caia, o nome que sai é um que o Windows grava como está, e a
    /// régua aplicada de novo não o muda.
    #[test]
    fn the_result_is_what_windows_stores_wherever_the_cut_falls() {
        let tails = [
            ".exe.aaaaaaaaaaaaaaaaaaaaaaaa",
            ".exe aaaaaaaaaaaaaaaaaaaaaaaa",
            ".exe....aaaaaaaaaaaaaaaaaaaaaaaa",
            ". . . . . . . . . . . . . . . .js",
            "______________________________",
        ];
        for tail in tails {
            for stem in 0..140 {
                for fill in ["a", "_", "é", "😀"] {
                    let name = safe(&format!("{}{tail}", fill.repeat(stem)));
                    assert!(!name.is_empty() && name.chars().count() <= MAX_NAME_CHARS + 1);
                    assert!(!name.ends_with(['.', ' ']), "{name:?} mudaria ao ser gravado");
                    assert_eq!(safe(&name), name, "a régua é estável");
                }
            }
        }
    }

    #[test]
    fn extension_is_lowercase_and_ignores_leading_dots() {
        assert_eq!(extension("Foto.JPG").as_deref(), Some("jpg"));
        assert_eq!(extension("arquivo.tar.gz").as_deref(), Some("gz"));
        assert_eq!(extension(".bashrc"), None);
        assert_eq!(extension("sem-extensao"), None);
        assert_eq!(extension("termina."), None);
    }

    #[test]
    fn unique_names_count_from_two_before_the_extension() {
        let taken: HashSet<&str> = ["nota.pdf", "nota (2).pdf", "LEIA"].into_iter().collect();
        let unique = |raw: &str| -> String {
            let name: SafeFileName = safe_file_name(raw);
            unique_file_name(&name, |candidate| taken.contains(candidate)).into()
        };
        assert_eq!(unique("nota.pdf"), "nota (3).pdf");
        assert_eq!(unique("LEIA"), "LEIA (2)");
        assert_eq!(unique("livre.txt"), "livre.txt");
    }
}
