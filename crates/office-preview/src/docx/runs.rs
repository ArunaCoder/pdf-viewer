//! O conteúdo de um parágrafo: texto, campos, imagens, desenhos e chamadas de nota.

use std::borrow::Cow;
use std::rc::Rc;

use roxmltree::Node;

use super::alternate;
use super::fields::Output;
use super::reader::{Place, Reader};
use super::styles::RunProps;
use crate::sink::{Extent, has_content};
use crate::symbols::SymbolFont;
use crate::xml::{attr, child, elements, is};
use crate::{Align, Block, FootnoteKind, Inline, Marks, Omission, Paragraph, Role};

/// Como um trecho é escrito.
#[derive(Clone, Copy)]
struct Style {
    marks: Marks,
    /// A fonte de símbolos do trecho: as letras dele são desenhos.
    font: Option<SymbolFont>,
}

/// O que se acha dentro de um desenho, e o que ele é quando a imagem dele não entra.
struct Graphic {
    found: bool,
    lost_image: Omission,
}

impl Reader<'_, '_> {
    /// Os trechos de `container`, num parágrafo cujo estilo dá `base` ao texto.
    pub fn inlines(&mut self, container: Node<'_, '_>, base: &RunProps, at: Place, out: &mut Vec<Inline>) {
        if !self.sink.descend(at.depth) {
            return;
        }
        for node in elements(container) {
            if self.sink.is_exhausted() {
                return;
            }
            match node.tag_name().name() {
                "pPr" => {}
                "r" => self.run(node, base, at, out),
                "oMath" | "oMathPara" => self.omit(Omission::Equation, at, out),
                "subDoc" => self.omit(Omission::Import, at, out),
                "hyperlink" => {
                    let start = Extent::of(out);
                    self.inlines(node, base, at.deeper(), out);
                    let rels = Rc::clone(&self.part.rels);
                    if let Some(target) = attr(node, "id").and_then(|id| rels.link(id)) {
                        self.sink.push_link_target(out, start, target);
                    }
                }
                "fldSimple" if self.part.fields.is_hidden(node) => {}
                "fldSimple" => {
                    let output = self.part.fields.output(node).cloned();
                    if let Some(output) = &output {
                        self.field(output, base.marks(), at, out);
                    }
                    if !output.is_some_and(|output| output.replaces_result()) {
                        self.inlines(node, base, at.deeper(), out);
                    }
                }
                _ => {
                    if let Some((inner, at)) = self.unwrap(node, at) {
                        self.inlines(inner, base, at, out);
                    }
                }
            }
        }
    }

    fn run(&mut self, run: Node<'_, '_>, base: &RunProps, at: Place, out: &mut Vec<Inline>) {
        let props = self.definitions.styles.run(child(run, "rPr"), base);
        if props.is_hidden() {
            if elements(run).any(|node| self.is_visible(node)) {
                self.tally.hidden += 1;
                self.sink.count(Omission::HiddenText);
            }
            return;
        }
        let style = Style {
            marks: props.marks(),
            font: props.symbol_font(),
        };
        self.run_content(run, style, at.deeper(), out);
    }

    /// Se o filho de um trecho apareceria, não fosse o texto oculto.
    fn is_visible(&self, node: Node<'_, '_>) -> bool {
        const VISIBLE: [&str; 5] = ["t", "sym", "drawing", "pict", "object"];
        VISIBLE.iter().any(|name| is(node, name)) && !self.part.fields.is_hidden(node)
    }

    fn run_content(&mut self, run: Node<'_, '_>, style: Style, at: Place, out: &mut Vec<Inline>) {
        if !self.sink.descend(at.depth) {
            return;
        }
        // Depois da chamada de nota com símbolo próprio, o texto do trecho é o símbolo, que
        // já foi escrito como chamada.
        let mut skips_mark = false;
        for node in elements(run) {
            if self.part.fields.is_hidden(node) {
                continue;
            }
            match node.tag_name().name() {
                "t" | "delText" | "sym" if skips_mark => {}
                "t" | "delText" => self.text(node.text().unwrap_or_default(), style, at, out),
                "tab" | "ptab" => self.write("\t", style.marks, at, out),
                "br" | "cr" => self.push(Inline::Break, at, out),
                "noBreakHyphen" => self.write("\u{2011}", style.marks, at, out),
                "sym" => self.symbol(node, style, at, out),
                "drawing" | "pict" => self.graphic(node, (Omission::Image, Omission::Drawing), at, out),
                "object" => self.graphic(node, (Omission::Object, Omission::Object), at, out),
                "contentPart" => self.omit(Omission::Drawing, at, out),
                "pgNum" => self.push(Inline::PageNumber, at, out),
                "commentReference" => self.sink.count(Omission::Comment),
                "footnoteReference" => skips_mark = self.note(FootnoteKind::Footnote, node, at, out),
                "endnoteReference" => skips_mark = self.note(FootnoteKind::Endnote, node, at, out),
                "fldChar" => {
                    if let Some(output) = self.part.fields.output(node).cloned() {
                        self.field(&output, style.marks, at, out);
                    }
                }
                "ruby" => self.ruby(node, style, at, out),
                "AlternateContent" => {
                    if let Some(branch) = alternate(node) {
                        self.run_content(branch, style, at.deeper(), out);
                    }
                }
                // `w:softHyphen` só aparece quando a linha quebra nele; o resto são o código
                // dos campos, marcas de layout e a repetição do número dentro da nota.
                _ => {}
            }
        }
    }

    /// Escreve `text`, com o espaço em branco do XML — quebra de linha e tabulação, que num
    /// `w:t` são só formatação do arquivo — como espaço.
    fn text(&mut self, text: &str, style: Style, at: Place, out: &mut Vec<Inline>) {
        let text = if text.contains(['\n', '\t', '\r']) {
            Cow::Owned(text.replace(['\n', '\t', '\r'], " "))
        } else {
            Cow::Borrowed(text)
        };
        if !text.is_empty() {
            self.count_live(at);
            let marks = style.marks.with(at.revision, true);
            self.sink.push_symbols(out, &text, marks, style.font);
        }
    }

    /// Um `w:sym`: a fonte e o código do caractere.
    fn symbol(&mut self, node: Node<'_, '_>, style: Style, at: Place, out: &mut Vec<Inline>) {
        let c = attr(node, "char")
            .and_then(|code| u32::from_str_radix(code, 16).ok())
            .and_then(char::from_u32);
        let font = attr(node, "font").and_then(SymbolFont::from_name);
        match c {
            Some(c) => self.text(&c.to_string(), Style { font, ..style }, at, out),
            None => self.omit(Omission::Symbol, at, out),
        }
    }

    /// Texto com anotação de leitura: a anotação vai entre parênteses, como o navegador a
    /// escreve sem suporte a ela.
    fn ruby(&mut self, node: Node<'_, '_>, style: Style, at: Place, out: &mut Vec<Inline>) {
        let base = RunProps::default();
        if let Some(text) = child(node, "rubyBase") {
            self.inlines(text, &base, at.deeper(), out);
        }
        if let Some(reading) = child(node, "rt") {
            self.write(" (", style.marks, at, out);
            self.inlines(reading, &base, at.deeper(), out);
            self.write(")", style.marks, at, out);
        }
    }

    fn field(&mut self, output: &Output, marks: Marks, at: Place, out: &mut Vec<Inline>) {
        match output {
            Output::Text(text) => self.write(text, marks, at, out),
            Output::PageNumber => self.push(Inline::PageNumber, at, out),
            Output::PageCount => self.push(Inline::PageCount, at, out),
            Output::ListNumber => self.omit(Omission::Number, at, out),
            Output::Equation => self.omit(Omission::Equation, at, out),
            Output::Missing => self.omit(Omission::Field, at, out),
        }
    }

    /// Escreve a chamada de uma nota e devolve se o símbolo dela veio no texto do trecho.
    fn note(&mut self, kind: FootnoteKind, node: Node<'_, '_>, at: Place, out: &mut Vec<Inline>) -> bool {
        let Some(id) = attr(node, "id") else {
            return false;
        };
        let has_mark = attr(node, "customMarkFollows").is_some_and(|value| matches!(value, "1" | "true" | "on"));
        let mark = has_mark.then(|| custom_mark(node)).filter(|mark| !mark.is_empty());
        let skips_mark = mark.is_some();
        let index = self.cite(kind, id, mark, at);
        self.push(Inline::Note(index), at, out);
        skips_mark
    }

    /// Um desenho: as imagens e os textos dele ou, sem nada disso, a marca de que ele existe.
    fn graphic(
        &mut self,
        node: Node<'_, '_>,
        (lost_image, nothing): (Omission, Omission),
        at: Place,
        out: &mut Vec<Inline>,
    ) {
        let mut graphic = Graphic {
            found: false,
            lost_image,
        };
        self.graphic_parts(node, &mut graphic, at, out);
        if !graphic.found {
            self.omit(nothing, at, out);
        }
    }

    fn graphic_parts(&mut self, parent: Node<'_, '_>, graphic: &mut Graphic, at: Place, out: &mut Vec<Inline>) {
        for node in elements(parent) {
            match node.tag_name().name() {
                "txbxContent" => graphic.found |= self.text_box(node, at),
                // `r:link` sem `r:embed`: a imagem está fora do arquivo e não é buscada.
                "blip" => {
                    graphic.found = true;
                    self.image(attr(node, "embed"), graphic.lost_image, at, out);
                }
                "imagedata" => {
                    graphic.found = true;
                    let id = attr(node, "id").or_else(|| attr(node, "relid"));
                    self.image(id, graphic.lost_image, at, out);
                }
                // O texto artístico, que é como o Word grava a marca d'água "MINUTA".
                "textpath" => graphic.found |= self.word_art(attr(node, "string").unwrap_or_default()),
                "AlternateContent" => {
                    if let Some(branch) = alternate(node) {
                        self.graphic_parts(branch, graphic, at, out);
                    }
                }
                _ => self.graphic_parts(node, graphic, at, out),
            }
        }
    }

    /// Lê uma caixa de texto, que entra depois do parágrafo; `false` se não há o que ler.
    fn text_box(&mut self, content: Node<'_, '_>, at: Place) -> bool {
        let blocks = self.story(|reader| reader.blocks(content, at.deeper()));
        self.push_box(blocks)
    }

    fn word_art(&mut self, text: &str) -> bool {
        let mut inlines = Vec::new();
        self.sink.push_text(&mut inlines, text, Marks::default());
        self.push_box(vec![Block::Paragraph(Paragraph {
            role: Role::Body,
            marker: None,
            align: Align::Center,
            inlines,
        })])
    }

    fn push_box(&mut self, blocks: Vec<Block>) -> bool {
        if !has_content(&blocks) || !self.sink.take_block() {
            return false;
        }
        self.boxes.push(Block::TextBox(blocks));
        true
    }

    fn image(&mut self, id: Option<&str>, lost: Omission, at: Place, out: &mut Vec<Inline>) {
        let image = id
            .and_then(|id| self.part.rels.target(id))
            .and_then(|path| self.sink.image(self.archive, path));
        // A imagem não tem como levar a marca de excluída; sem ela, pareceria valer.
        match image.filter(|_| !at.is_deleted()) {
            Some(index) => self.push(Inline::Image(index), at, out),
            None => self.omit(lost, at, out),
        }
    }

    fn write(&mut self, text: &str, marks: Marks, at: Place, out: &mut Vec<Inline>) {
        if !text.is_empty() {
            self.count_live(at);
            let marks = marks.with(at.revision, true);
            self.sink.push_text(out, text, marks);
        }
    }

    fn push(&mut self, inline: Inline, at: Place, out: &mut Vec<Inline>) {
        self.count_live(at);
        self.sink.push_inline(out, inline, 1);
    }

    fn omit(&mut self, omission: Omission, at: Place, out: &mut Vec<Inline>) {
        self.count_live(at);
        self.sink.omit(out, omission);
    }

    const fn count_live(&mut self, at: Place) {
        if !at.is_deleted() {
            self.tally.live += 1;
        }
    }
}

/// O símbolo que o autor escolheu para uma nota: o texto que vem depois da chamada no
/// mesmo trecho.
fn custom_mark(reference: Node<'_, '_>) -> String {
    reference
        .next_siblings()
        .take(8)
        .filter(|node| is(*node, "t"))
        .filter_map(|node| node.text())
        .collect::<String>()
        .chars()
        .take(16)
        .collect()
}
