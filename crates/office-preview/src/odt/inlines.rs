//! O conteúdo de um parágrafo: texto, campos, notas, imagens, desenhos e revisões.

use roxmltree::Node;

use super::reader::{Place, Reader};
use super::styles::TextProps;
use crate::archive::resolve_path;
use crate::sink::{Extent, ends_in_space, first_chars, has_content};
use crate::xml::{attr, child, elements, is};
use crate::{Block, Footnote, FootnoteKind, Inline, Marks, Omission};

/// As molduras, desenhos e campos de formulário.
pub const GRAPHICS: &[&str] = &[
    "frame",
    "g",
    "control",
    "custom-shape",
    "rect",
    "ellipse",
    "circle",
    "line",
    "polyline",
    "polygon",
    "regular-polygon",
    "path",
    "connector",
    "measure",
    "caption",
];

/// O teto de espaços de um `text:s`.
const MAX_SPACES: usize = 1_000;

/// O teto de caracteres da chamada de uma nota.
const MAX_LABEL_CHARS: usize = 16;

impl<'d, 'i> Reader<'_, '_, 'd, 'i> {
    /// O conteúdo de `container`, com as propriedades `props`.
    pub fn inlines(&mut self, container: Node<'d, 'i>, props: TextProps, at: Place, out: &mut Vec<Inline>) {
        if !self.sink.descend(at.depth) {
            return;
        }
        if props.is_hidden() {
            if has_text(container) {
                self.skipped_hidden += 1;
                self.sink.count(Omission::HiddenText);
            }
            return;
        }
        for node in container.children() {
            if self.sink.is_exhausted() {
                return;
            }
            if node.is_text() {
                self.text(node.text().unwrap_or_default(), props, at, out);
            } else if node.is_element() {
                self.inline(node, props, at, out);
            }
        }
    }

    /// Um elemento dentro do texto.
    pub fn inline(&mut self, node: Node<'d, 'i>, props: TextProps, at: Place, out: &mut Vec<Inline>) {
        match node.tag_name().name() {
            "s" => {
                let count = attr(node, "c").and_then(|count| count.parse().ok()).unwrap_or(1);
                let spaces = " ".repeat(count.clamp(1, MAX_SPACES));
                self.sink.push_text(out, &spaces, self.marks(props, at));
            }
            "tab" => self.sink.push_text(out, "\t", self.marks(props, at)),
            "line-break" => self.sink.push_inline(out, Inline::Break, 1),
            "span" => {
                let props = self.styles.text(attr(node, "style-name"), props);
                self.inlines(node, props, at.deeper(), out);
            }
            "note" => self.note(node, at, out),
            "ruby" => self.ruby(node, props, at, out),
            "annotation" => self.sink.count(Omission::Comment),
            "change-start" | "change-end" | "change" => self.change(node, props, at, out),
            "page-number" if self.paged || !has_text(node) => self.sink.push_inline(out, Inline::PageNumber, 1),
            "page-count" if self.paged || !has_text(node) => self.sink.push_inline(out, Inline::PageCount, 1),
            name if GRAPHICS.contains(&name) => self.graphic(node, at, out),
            "hidden-text" if attr(node, "is-hidden") == Some("true") => {
                self.skipped_hidden += 1;
                self.sink.count(Omission::HiddenText);
            }
            // O número gravado do item já foi lido; o código de um script não é texto; e a
            // variável de `text:display="none"` foi feita para não aparecer.
            "number" | "script" | "event-listeners" => {}
            _ if attr(node, "display") == Some("none") => {}
            // O link do texto e o de um desenho; o `#` leva a um ponto do próprio documento.
            "a" => {
                let start = Extent::of(out);
                self.inlines(node, props, at.deeper(), out);
                if let Some(target) = attr(node, "href").filter(|href| !href.starts_with('#')) {
                    self.sink.push_link_target(out, start, target);
                }
            }
            // Campo (data, autor, referência): vale o texto que mostra.
            _ => self.inlines(node, props, at.deeper(), out),
        }
    }

    fn marks(&self, props: TextProps, at: Place) -> Marks {
        props
            .marks()
            .with(Marks::DELETED, at.deleted)
            .with(Marks::INSERTED, !at.deleted && !self.inserting.is_empty())
    }

    /// Texto corrido, com o espaço em branco juntado como o ODF manda (ISO/IEC 26300
    /// §6.1.2): sequência de espaço, tabulação e quebra vira um espaço, e o espaço no
    /// começo do parágrafo some. O espaço que conta vem em `text:s`.
    fn text(&mut self, raw: &str, props: TextProps, at: Place, out: &mut Vec<Inline>) {
        let mut collapsed = String::with_capacity(raw.len());
        let mut after_space = ends_in_space(out);
        for c in raw.chars() {
            if matches!(c, ' ' | '\t' | '\n' | '\r') {
                if !after_space {
                    collapsed.push(' ');
                    after_space = true;
                }
            } else {
                collapsed.push(c);
                after_space = false;
            }
        }
        self.sink
            .push_symbols(out, &collapsed, self.marks(props, at), props.symbol_font());
    }

    /// Uma revisão: o começo ou o fim de uma inclusão, ou o ponto de uma exclusão, cujo
    /// conteúdo fica guardado no começo do documento.
    fn change(&mut self, node: Node<'d, 'i>, props: TextProps, at: Place, out: &mut Vec<Inline>) {
        let Some(id) = attr(node, "change-id") else {
            return;
        };
        match node.tag_name().name() {
            "change-start" => {
                if self.insertions.contains(id) {
                    self.inserting.insert(id);
                }
            }
            "change-end" => {
                self.inserting.remove(id);
            }
            _ => {
                let Some(deletion) = self.deletions.remove(id) else {
                    return;
                };
                let mut paragraphs = Vec::new();
                outer_paragraphs(deletion, &mut paragraphs);
                for (index, paragraph) in paragraphs.into_iter().enumerate() {
                    if index > 0 {
                        self.sink.push_inline(out, Inline::Break, 1);
                    }
                    let own = self.styles.paragraph(attr(paragraph, "style-name")).text;
                    self.inlines(paragraph, own.or(props), at.deleted().deeper(), out);
                }
            }
        }
    }

    fn note(&mut self, node: Node<'d, 'i>, at: Place, out: &mut Vec<Inline>) {
        let kind = match attr(node, "note-class") {
            Some("endnote") => FootnoteKind::Endnote,
            _ => FootnoteKind::Footnote,
        };
        let label = child(node, "note-citation")
            .and_then(|citation| attr(citation, "label").or_else(|| citation.text()))
            .map(|label| first_chars(label.trim(), MAX_LABEL_CHARS).to_owned())
            .filter(|label| !label.is_empty());
        let index = self.footnotes.len();
        self.footnotes.push(Footnote {
            kind,
            label,
            blocks: Vec::new(),
        });
        self.sink.push_inline(out, Inline::Note(index), 1);
        let Some(body) = child(node, "note-body") else {
            self.sink.count(Omission::NoteText);
            return;
        };
        let blocks = self.story(|reader| reader.blocks(body, at.deeper()));
        if let Some(note) = self.footnotes.get_mut(index) {
            note.blocks = blocks;
        }
    }

    /// Texto com anotação de leitura: a anotação vai entre parênteses.
    fn ruby(&mut self, node: Node<'d, 'i>, props: TextProps, at: Place, out: &mut Vec<Inline>) {
        if let Some(base) = child(node, "ruby-base") {
            self.inlines(base, props, at.deeper(), out);
        }
        if let Some(reading) = child(node, "ruby-text") {
            let marks = self.marks(props, at);
            self.sink.push_text(out, " (", marks);
            self.inlines(reading, props, at.deeper(), out);
            self.sink.push_text(out, ")", marks);
        }
    }

    /// Um desenho: a imagem e o texto dele ou, sem nada disso, a marca de que ele existe.
    fn graphic(&mut self, node: Node<'d, 'i>, at: Place, out: &mut Vec<Inline>) {
        if !self.sink.descend(at.depth) {
            return;
        }
        match node.tag_name().name() {
            "g" => {
                for inner in elements(node).filter(|node| !is(*node, "title") && !is(*node, "desc")) {
                    self.inline(inner, TextProps::default(), at.deeper(), out);
                }
            }
            "frame" => self.frame(node, at, out),
            "control" => self.sink.omit(out, Omission::Object),
            _ => {
                if !self.text_box(node, at) {
                    self.sink.omit(out, Omission::Drawing);
                }
            }
        }
    }

    /// Uma moldura. As imagens dela são versões da mesma — o `LibreOffice` grava o SVG e um
    /// PNG substituto —, e vale a primeira que o navegador desenha.
    fn frame(&mut self, frame: Node<'d, 'i>, at: Place, out: &mut Vec<Inline>) {
        let mut found = false;
        let mut lost = None;
        for node in elements(frame) {
            match node.tag_name().name() {
                "text-box" => {
                    self.text_box(node, at);
                    found = true;
                }
                "image" if !found => {
                    // A imagem não tem como levar a marca de excluída; sem ela, pareceria valer.
                    let image = internal_part(node)
                        .filter(|_| !at.deleted)
                        .and_then(|path| self.sink.image(self.archive, &path));
                    if let Some(index) = image {
                        self.sink.push_inline(out, Inline::Image(index), 1);
                        found = true;
                    } else {
                        lost.get_or_insert(Omission::Image);
                    }
                }
                "object" if self.is_equation(node) => {
                    lost.get_or_insert(Omission::Equation);
                }
                "object" | "object-ole" | "plugin" | "applet" | "floating-frame" => {
                    lost.get_or_insert(Omission::Object);
                }
                _ => {}
            }
        }
        if !found {
            self.sink.omit(out, lost.unwrap_or(Omission::Drawing));
        }
    }

    fn is_equation(&self, object: Node<'_, '_>) -> bool {
        child(object, "math").is_some() || internal_part(object).is_some_and(|path| self.formulas.contains(&path))
    }

    /// Lê o texto de um desenho, que entra depois do parágrafo; `false` se não há texto.
    fn text_box(&mut self, node: Node<'d, 'i>, at: Place) -> bool {
        let blocks = self.story(|reader| reader.blocks(node, at.deeper()));
        if !has_content(&blocks) || !self.sink.take_block() {
            return false;
        }
        self.boxes.push(Block::TextBox(blocks));
        true
    }
}

fn has_text(node: Node<'_, '_>) -> bool {
    node.descendants()
        .any(|inner| inner.is_text() && inner.text().is_some_and(|text| !text.trim().is_empty()))
}

/// Os parágrafos sob `node`, sem os que estão dentro de outro.
fn outer_paragraphs<'d, 'i>(node: Node<'d, 'i>, out: &mut Vec<Node<'d, 'i>>) {
    for inner in elements(node) {
        if is(inner, "p") || is(inner, "h") {
            out.push(inner);
        } else {
            outer_paragraphs(inner, out);
        }
    }
}

/// A parte do pacote que o `xlink:href` aponta; `None` para endereço ou arquivo de fora.
fn internal_part(node: Node<'_, '_>) -> Option<String> {
    let href = attr(node, "href")?;
    let is_internal = !href.contains(':') && !href.starts_with('/') && !href.starts_with("..");
    is_internal.then(|| resolve_path("", href))
}
