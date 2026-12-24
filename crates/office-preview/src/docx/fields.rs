//! Os campos do Word: um código (`PAGE`, `REF …`) e o resultado que o editor salvou dele.
//!
//! Um campo se espalha por vários trechos e até parágrafos, entre as marcas `begin`,
//! `separate` e `end`, e um campo pode ter outro dentro do código. O que está na parte do
//! código não é texto do documento. Por isso os campos são casados antes da leitura: a marca
//! sem par, de arquivo danificado, não pode esconder o resto do texto.

use std::collections::{HashMap, HashSet};

use roxmltree::{Node, NodeId};

use super::toggle_on;
use crate::sink::first_chars;
use crate::symbols::SymbolFont;
use crate::xml::{attr, child, elements, is, number_attr};

/// Quanto do código do campo se guarda: só o nome e os primeiros argumentos interessam.
const MAX_CODE_CHARS: usize = 512;

/// Quantos campos abertos, um dentro do outro, são acompanhados; o Word para em 20. Os mais
/// fundos contam como parte do campo em que estão.
const MAX_NESTED: usize = 32;

/// Os campos que não mostram nada, por definição: marcas de índice, atribuições, saltos.
const SILENT: &[&str] = &[
    "ADVANCE",
    "ASK",
    "BOOKMARK",
    "HYPERLINK",
    "NEXT",
    "NEXTIF",
    "PRIVATE",
    "RD",
    "SET",
    "SKIPIF",
    "TA",
    "TC",
    "XE",
];

/// O que o leitor escreve no lugar de um campo.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Output {
    /// Este texto.
    Text(String),
    /// O número da página.
    PageNumber,
    /// O total de páginas.
    PageCount,
    /// Um número de lista que só o editor calcula.
    ListNumber,
    /// Uma equação.
    Equation,
    /// Um valor que o arquivo não traz salvo.
    Missing,
}

impl Output {
    /// Se isto entra no lugar do resultado salvo, que vale só para uma das páginas.
    pub const fn replaces_result(&self) -> bool {
        !matches!(self, Self::Text(_))
    }
}

/// Os campos de uma parte do documento, já casados.
#[derive(Default)]
pub struct Fields {
    /// Os elementos que não são texto do documento.
    hidden: HashSet<NodeId>,
    /// O que escrever na marca que abre o campo.
    outputs: HashMap<NodeId, Output>,
}

impl Fields {
    /// Os campos sob `root`. Num cabeçalho ou rodapé (`paged`), o número de página salvo é o
    /// da última página que o editor desenhou, e não vale para as outras.
    pub fn read(root: Node<'_, '_>, paged: bool) -> Self {
        let mut fields = Self::default();
        fields.story(root, paged);
        fields
    }

    pub fn is_hidden(&self, node: Node<'_, '_>) -> bool {
        self.hidden.contains(&node.id())
    }

    pub fn output(&self, node: Node<'_, '_>) -> Option<&Output> {
        self.outputs.get(&node.id())
    }

    /// Os campos de um texto contínuo: o corpo, ou o de uma caixa de texto dentro dele.
    fn story(&mut self, root: Node<'_, '_>, paged: bool) {
        self.walk(root, paged, &mut Open::default());
    }

    fn walk(&mut self, parent: Node<'_, '_>, paged: bool, open: &mut Open) {
        let in_run = is(parent, "r");
        for node in elements(parent) {
            match node.tag_name().name() {
                "fldChar" if in_run => self.mark(node, paged, open),
                "instrText" => {
                    if let Some(field) = open.current() {
                        field.extend_code(node.text().unwrap_or_default());
                    }
                }
                "txbxContent" => self.story(node, paged),
                "fldSimple" => {
                    note_content(node, &mut open.fields);
                    let code = attr(node, "instr").unwrap_or_default();
                    if let Some(output) = output(code, None, paged, has_text(node)) {
                        self.outputs.insert(node.id(), output);
                    }
                    self.walk(node, paged, open);
                }
                _ => {
                    if in_run {
                        note_content(node, &mut open.fields);
                    }
                    self.walk(node, paged, open);
                }
            }
        }
    }

    fn mark(&mut self, node: Node<'_, '_>, paged: bool, open: &mut Open) {
        match attr(node, "fldCharType") {
            Some("begin") if open.fields.len() < MAX_NESTED => {
                // Dentro do código de outro campo, nem o que este mostraria aparece.
                note_content(node, &mut open.fields);
                open.fields.push(OpenField::new(node));
            }
            Some("begin") => open.ignored += 1,
            Some("separate") => {
                if let Some(field) = open.current() {
                    field.in_result = true;
                }
            }
            Some("end") if open.ignored > 0 => open.ignored -= 1,
            Some("end") => {
                if let Some(field) = open.fields.pop() {
                    self.close(field, paged);
                }
            }
            _ => {}
        }
    }

    fn close(&mut self, field: OpenField, paged: bool) {
        let output = output(&field.code, field.form, paged, field.has_result);
        if output.as_ref().is_some_and(Output::replaces_result) {
            self.hidden.extend(field.result);
        }
        self.hidden.extend(field.concealed);
        if let Some(output) = output {
            self.outputs.insert(field.begin, output);
        }
    }
}

/// Os campos abertos, do mais externo ao mais interno.
#[derive(Default)]
struct Open {
    fields: Vec<OpenField>,
    /// Quantos foram abertos além de [`MAX_NESTED`].
    ignored: usize,
}

impl Open {
    /// O campo mais interno; `None` também dentro de um que não é acompanhado.
    fn current(&mut self) -> Option<&mut OpenField> {
        self.fields.last_mut().filter(|_| self.ignored == 0)
    }
}

/// Um campo aberto, à espera do `end`.
struct OpenField {
    begin: NodeId,
    code: String,
    /// O valor de um campo de formulário, que vem na própria marca.
    form: Option<String>,
    in_result: bool,
    has_result: bool,
    /// O conteúdo do resultado.
    result: Vec<NodeId>,
    /// O conteúdo que está na parte do código.
    concealed: Vec<NodeId>,
}

impl OpenField {
    fn new(begin: Node<'_, '_>) -> Self {
        Self {
            begin: begin.id(),
            code: String::new(),
            form: child(begin, "ffData").and_then(form_value),
            in_result: false,
            has_result: false,
            result: Vec::new(),
            concealed: Vec::new(),
        }
    }

    fn extend_code(&mut self, text: &str) {
        let room = MAX_CODE_CHARS.saturating_sub(self.code.len());
        self.code.push_str(first_chars(text, room));
    }
}

/// Registra um conteúdo nos campos em que ele está: no resultado do mais interno e, dentro
/// do código de algum, no mais externo deles, que é quem o esconde.
fn note_content(node: Node<'_, '_>, open: &mut [OpenField]) {
    if is(node, "rPr") {
        return;
    }
    for field in open.iter_mut().rev().take_while(|field| field.in_result) {
        field.has_result = true;
    }
    if let Some(field) = open.last_mut().filter(|field| field.in_result) {
        field.result.push(node.id());
    }
    if let Some(field) = open.iter_mut().find(|field| !field.in_result) {
        field.concealed.push(node.id());
    }
}

fn has_text(node: Node<'_, '_>) -> bool {
    node.descendants()
        .any(|inner| is(inner, "t") && inner.text().is_some_and(|text| !text.is_empty()))
}

/// O que um campo de formulário antigo mostra: a caixa marcada ou não, ou a opção escolhida.
fn form_value(data: Node<'_, '_>) -> Option<String> {
    if let Some(check_box) = child(data, "checkBox") {
        let state = child(check_box, "checked").or_else(|| child(check_box, "default"));
        let symbol = if state.is_some_and(toggle_on) { "☒" } else { "☐" };
        return Some(symbol.to_owned());
    }
    let list = child(data, "ddList")?;
    let chosen = child(list, "result")
        .or_else(|| child(list, "default"))
        .and_then(|node| number_attr(node, "val"))
        .unwrap_or(0);
    elements(list)
        .filter(|entry| is(*entry, "listEntry"))
        .nth(usize::try_from(chosen).ok()?)
        .and_then(|entry| attr(entry, "val"))
        .map(str::to_owned)
}

/// O que escrever no lugar do campo de código `code`; `None` quando basta o resultado salvo,
/// ou quando o campo não mostra nada.
fn output(code: &str, form: Option<String>, paged: bool, has_result: bool) -> Option<Output> {
    let mut words = code.split_whitespace();
    let name = words.next().unwrap_or_default().to_ascii_uppercase();
    match name.as_str() {
        "PAGE" if paged || !has_result => return Some(Output::PageNumber),
        "NUMPAGES" if paged || !has_result => return Some(Output::PageCount),
        "SECTIONPAGES" if paged => return Some(Output::Missing),
        _ if has_result => return None,
        "AUTONUM" | "AUTONUMLGL" | "AUTONUMOUT" | "LISTNUM" => return Some(Output::ListNumber),
        "EQ" => return Some(Output::Equation),
        // O texto do botão vem depois do nome da macro, no próprio código.
        "MACROBUTTON" | "GOTOBUTTON" => {
            words.next();
            return Some(Output::Text(words.collect::<Vec<_>>().join(" ")));
        }
        "SYMBOL" => return Some(symbol(words).map_or(Output::Missing, Output::Text)),
        _ => {}
    }
    if let Some(value) = form {
        return Some(Output::Text(value));
    }
    (!name.is_empty() && !SILENT.contains(&name.as_str())).then_some(Output::Missing)
}

/// O caractere de um campo `SYMBOL 254 \f "Wingdings"`.
fn symbol<'c>(mut words: impl Iterator<Item = &'c str>) -> Option<String> {
    let code = words.next()?;
    let code = match code.strip_prefix("0x").or_else(|| code.strip_prefix("0X")) {
        Some(hex) => u32::from_str_radix(hex, 16).ok()?,
        None => code.parse().ok()?,
    };
    let c = char::from_u32(code)?;
    let rest = words.collect::<Vec<_>>().join(" ");
    let name = rest.split("\\f").nth(1)?.trim_start();
    let name = match name.strip_prefix('"') {
        Some(quoted) => quoted.split('"').next()?,
        None => name.split_whitespace().next()?,
    };
    SymbolFont::from_name(name)?.symbol(c).map(String::from)
}

#[cfg(test)]
mod tests {
    use super::{Output, output};

    fn of(code: &str) -> Option<Output> {
        output(code, None, false, false)
    }

    #[test]
    fn a_field_without_a_saved_value_says_what_is_missing() {
        assert_eq!(of(" DATE \\@ \"dd/MM/yyyy\" "), Some(Output::Missing));
        assert_eq!(of("listnum"), Some(Output::ListNumber));
        assert_eq!(of("EQ \\f(1;2)"), Some(Output::Equation));
        assert_eq!(of("XE \"termo\""), None, "a marca de índice não mostra nada");
        assert_eq!(of(""), None);
        assert_eq!(output("DATE", None, false, true), None, "vale o resultado salvo");
    }

    #[test]
    fn a_field_that_carries_its_text_in_the_code_shows_it() {
        let text = |text: &str| Some(Output::Text(text.to_owned()));
        assert_eq!(of("MACROBUTTON NoMacro [Clique aqui]"), text("[Clique aqui]"));
        assert_eq!(of("SYMBOL 254 \\f \"Wingdings\" \\s 12"), text("☑"));
        assert_eq!(of("SYMBOL 0xA8 \\f Wingdings"), text("☐"));
        assert_eq!(of("SYMBOL 254 \\f Arial"), Some(Output::Missing));
    }

    #[test]
    fn the_page_number_is_only_replaced_where_it_repeats() {
        assert_eq!(output("PAGE", None, true, true), Some(Output::PageNumber));
        assert_eq!(output("NUMPAGES \\* Arabic", None, true, true), Some(Output::PageCount));
        assert_eq!(output("PAGE", None, false, true), None);
    }
}
