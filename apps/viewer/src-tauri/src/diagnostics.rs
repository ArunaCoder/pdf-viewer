//! O que se copia da tela Sobre para quem dá suporte: o fim do log, sem o que conte o que a
//! pessoa lê nem quem ela é.
//!
//! O log do app já não leva nome de documento (vide [`crate::logger`]). A máscara é para o que
//! chega nele escrito por outros — o erro do sistema, o de uma dependência, um panic —, e na
//! dúvida tira demais: o nome de um arquivo tem espaços, e não há como saber onde começa.

use std::fs::File;
use std::io::{self, Read as _, Seek as _, SeekFrom};
use std::path::Path;

/// O bastante para uma falha e o que veio antes dela, e ainda cabe numa mensagem.
const TAIL_BYTES: u64 = 64 * 1024;
const TAIL_LINES: usize = 200;

const HIDDEN_PATH: &str = "<caminho>";
const HIDDEN_FILE: &str = "<arquivo>";
const HIDDEN_WORD: &str = "<usuário>";

/// O que o Windows não aceita num nome de arquivo, menos o `?` de `\\?\`: onde um nome termina.
const FORBIDDEN_IN_NAMES: [char; 6] = ['<', '>', ':', '"', '|', '*'];

const DOCUMENT_EXTENSIONS: [&str; 24] = [
    "pdf", "doc", "docx", "docm", "odt", "rtf", "txt", "csv", "xls", "xlsx", "xlsm", "ods", "ppt", "pptx", "odp",
    "xml", "htm", "html", "jpg", "jpeg", "png", "tif", "tiff", "zip",
];

/// As últimas linhas do log em `path`, mascaradas. Sem log, um texto vazio.
///
/// # Errors
///
/// A falha de ler o arquivo que existe.
pub fn recent_log(path: &Path) -> io::Result<String> {
    let file = match File::open(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(String::new()),
        opened => opened?,
    };
    let names: Vec<String> = ["USERNAME", "COMPUTERNAME"]
        .iter()
        .filter_map(|variable| std::env::var(variable).ok())
        .collect();
    Ok(masked(&tail(file)?, &names))
}

fn tail(mut file: File) -> io::Result<String> {
    let skipped = file.metadata()?.len().saturating_sub(TAIL_BYTES);
    file.seek(SeekFrom::Start(skipped))?;
    let mut bytes = Vec::new();
    file.take(TAIL_BYTES).read_to_end(&mut bytes)?;
    let text = String::from_utf8_lossy(&bytes);
    // O corte cai no meio de uma linha.
    let cut = usize::from(skipped > 0);
    let lines: Vec<&str> = text.lines().skip(cut).collect();
    let first = lines.len().saturating_sub(TAIL_LINES);
    Ok(lines.get(first..).unwrap_or_default().join("\n"))
}

/// `text` sem caminhos, nomes de documento e as palavras de `names`.
fn masked(text: &str, names: &[String]) -> String {
    let lines: Vec<String> = text
        .lines()
        .map(|line| {
            // O começo é do logger: data, hora, módulo e nível.
            let (prefix, message) = line
                .split_once("] ")
                .filter(|_| line.starts_with('['))
                .map_or((String::new(), line), |(prefix, message)| {
                    (format!("{prefix}] "), message)
                });
            let message = without_file_names(&without_paths(message));
            let message = names.iter().fold(message, |message, name| without_name(&message, name));
            format!("{prefix}{message}")
        })
        .collect();
    lines.join("\n")
}

fn without_paths(line: &str) -> String {
    let mut masked = String::new();
    let mut rest = line;
    while let Some((before, path)) = path_start(rest).and_then(|at| rest.split_at_checked(at)) {
        masked.push_str(before);
        masked.push_str(HIDDEN_PATH);
        rest = path_end(path).and_then(|end| path.get(end..)).unwrap_or_default();
    }
    masked.push_str(rest);
    masked
}

/// Onde começa o primeiro caminho de `line`: `C:\…`, `\\servidor\…` ou `file:…`.
fn path_start(line: &str) -> Option<usize> {
    let mut previous = ' ';
    line.char_indices().find_map(|(at, char)| {
        let rest = line.get(at..)?;
        let begins_word = !previous.is_alphanumeric();
        previous = char;
        let mut next = rest.chars().skip(1);
        let drive = char.is_ascii_alphabetic() && next.next() == Some(':') && matches!(next.next(), Some('\\' | '/'));
        let address = rest.get(..6).is_some_and(|start| start.eq_ignore_ascii_case("file:/"));
        (rest.starts_with(r"\\") || (begins_word && (drive || address))).then_some(at)
    })
}

/// Onde `path` termina. Os dois-pontos da unidade fazem parte dele.
fn path_end(path: &str) -> Option<usize> {
    path.char_indices()
        .find(|&(at, char)| {
            let drive = char == ':' && path.get(at + 1..).is_some_and(|rest| rest.starts_with(['\\', '/']));
            FORBIDDEN_IN_NAMES.contains(&char) && !drive
        })
        .map(|(at, _)| at)
}

fn without_file_names(line: &str) -> String {
    let mut masked = String::new();
    let mut rest = line;
    while let Some((name, after)) = document_name_end(rest).and_then(|end| rest.split_at_checked(end)) {
        let kept = name.rfind(FORBIDDEN_IN_NAMES).map_or(0, |at| at + 1);
        masked.push_str(name.get(..kept).unwrap_or_default());
        masked.push_str(HIDDEN_FILE);
        rest = after;
    }
    masked.push_str(rest);
    masked
}

/// Onde termina o primeiro nome com extensão de documento.
fn document_name_end(line: &str) -> Option<usize> {
    line.match_indices('.').find_map(|(dot, _)| {
        let extension: String = line
            .get(dot + 1..)?
            .chars()
            .take_while(char::is_ascii_alphanumeric)
            .collect();
        DOCUMENT_EXTENSIONS
            .contains(&extension.to_ascii_lowercase().as_str())
            .then_some(dot + 1 + extension.len())
    })
}

/// `line` sem `name`, onde ele é uma palavra inteira.
fn without_name(line: &str, name: &str) -> String {
    let mut masked = String::new();
    let mut rest = line;
    while let Some((before, after)) = split_at_name(rest, name) {
        masked.push_str(before);
        masked.push_str(HIDDEN_WORD);
        rest = after;
    }
    masked.push_str(rest);
    masked
}

fn split_at_name<'a>(line: &'a str, name: &str) -> Option<(&'a str, &'a str)> {
    if name.is_empty() {
        return None;
    }
    line.char_indices().find_map(|(at, _)| {
        let (before, found) = line.split_at_checked(at)?;
        let (found, after) = found.split_at_checked(name.len())?;
        let whole = !before.ends_with(char::is_alphanumeric) && !after.starts_with(char::is_alphanumeric);
        (whole && found.to_lowercase() == name.to_lowercase()).then_some((before, after))
    })
}

#[cfg(test)]
mod tests {
    use std::error::Error;
    use std::fs;

    use super::{TAIL_LINES, masked, recent_log};

    #[test]
    fn paths_and_document_names_do_not_leave_the_computer() {
        for (line, expected) in [
            (
                r"opening C:\Users\Ana Maria\Laudo da Ana.pdf: access denied (os error 5)",
                "opening <caminho>: access denied (os error 5)",
            ),
            (r#"read "D:/fotos/rosto.jpg" failed"#, r#"read "<caminho>" failed"#),
            (r"\\servidor\juridico\acordo.docx: not found", "<caminho>: not found"),
            (r"\\?\C:\Users\Ana\x", "<caminho>"),
            ("loading FILE:///C:/Users/Ana/a%20b.pdf", "loading <caminho>"),
            ("printing Laudo da Ana.PDF: jammed", "<arquivo>: jammed"),
            (
                r#"name: "acordo (final).docx", 3 pages"#,
                r#"name: "<arquivo>", 3 pages"#,
            ),
            ("two: a.pdf: b.xml: end", "two:<arquivo>:<arquivo>: end"),
            ("welcome back, ana.", "welcome back, <usuário>."),
        ] {
            assert_eq!(masked(line, &["Ana".to_owned()]), expected, "{line}");
        }
    }

    #[test]
    fn what_support_needs_stays() {
        let line = "[2026-12-24][10:00:00][viewer_lib::state][WARN] panic at tao-0.34.5/src/window.rs:10:5: \
                    see https://example.com/a, analysis of document 7 (webview2 147.0.1)";
        assert_eq!(masked(line, &["ana".to_owned(), String::new()]), line);
    }

    #[test]
    fn only_the_end_of_a_long_log_is_read() -> Result<(), Box<dyn Error>> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("viewer.log");
        assert_eq!(recent_log(&path)?, "", "sem log, nada a mostrar");
        let lines: Vec<String> = (0..20_000).map(|number| format!("line {number}")).collect();
        fs::write(&path, lines.join("\n"))?;
        let recent = recent_log(&path)?;
        assert_eq!(recent.lines().count(), TAIL_LINES);
        assert_eq!(recent.lines().next_back(), Some("line 19999"));
        Ok(())
    }
}
