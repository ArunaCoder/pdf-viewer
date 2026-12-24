//! Os estilos do `.odt`, já resolvidos: cada um com o que herda pela cadeia
//! `style:parent-style-name`.

use std::collections::{BTreeMap, HashMap};
use std::rc::Rc;

use roxmltree::Node;

use super::lists::ListStyle;
use crate::symbols::SymbolFont;
use crate::xml::{attr, child, child_attr, elements, is};
use crate::{Align, Limits, Marks};

/// Quantos estilos a cadeia `style:parent-style-name` percorre; a cadeia cíclica para aqui.
const MAX_STYLE_CHAIN: usize = 16;

/// A posição vertical de um trecho.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Position {
    Baseline,
    Super,
    Sub,
}

#[derive(Debug, Clone, Copy)]
enum Font {
    Text,
    Symbol(SymbolFont),
}

impl From<Option<SymbolFont>> for Font {
    fn from(font: Option<SymbolFont>) -> Self {
        font.map_or(Self::Text, Self::Symbol)
    }
}

/// As propriedades de texto que um estilo define; `None` é a que ele deixa para o pai.
#[derive(Debug, Clone, Copy, Default)]
pub struct TextProps {
    bold: Option<bool>,
    italic: Option<bool>,
    underline: Option<bool>,
    strike: Option<bool>,
    capitals: Option<bool>,
    hidden: Option<bool>,
    position: Option<Position>,
    font: Option<Font>,
}

impl TextProps {
    fn read(node: Node<'_, '_>, fonts: &HashMap<&str, SymbolFont>) -> Self {
        let line = |style: &str, kind: &str| {
            attr(node, style)
                .or_else(|| attr(node, kind))
                .map(|value| value != "none")
        };
        let capitals = [("text-transform", "uppercase"), ("font-variant", "small-caps")];
        Self {
            bold: attr(node, "font-weight")
                .map(|weight| weight == "bold" || weight.parse::<u32>().is_ok_and(|weight| weight >= 600)),
            italic: attr(node, "font-style").map(|style| style == "italic" || style == "oblique"),
            underline: line("text-underline-style", "text-underline-type"),
            strike: line("text-line-through-style", "text-line-through-type"),
            capitals: capitals
                .into_iter()
                .filter_map(|(name, on)| attr(node, name).map(|value| value == on))
                .reduce(|a, b| a || b),
            hidden: attr(node, "display").map(|display| display == "none"),
            position: attr(node, "text-position").map(position),
            font: attr(node, "font-name")
                .map(|name| fonts.get(name).copied().or_else(|| SymbolFont::from_name(name)))
                .or_else(|| attr(node, "font-family").map(family))
                .map(Font::from),
        }
    }

    /// Estas propriedades, completadas pelas de `below` onde não há valor.
    pub fn or(self, below: Self) -> Self {
        Self {
            bold: self.bold.or(below.bold),
            italic: self.italic.or(below.italic),
            underline: self.underline.or(below.underline),
            strike: self.strike.or(below.strike),
            capitals: self.capitals.or(below.capitals),
            hidden: self.hidden.or(below.hidden),
            position: self.position.or(below.position),
            font: self.font.or(below.font),
        }
    }

    /// As marcas que estas propriedades desenham.
    pub fn marks(self) -> Marks {
        let on = |value: Option<bool>| value.unwrap_or(false);
        Marks::default()
            .with(Marks::BOLD, on(self.bold))
            .with(Marks::ITALIC, on(self.italic))
            .with(Marks::UNDERLINE, on(self.underline))
            .with(Marks::STRIKE, on(self.strike))
            .with(Marks::SUPERSCRIPT, self.position == Some(Position::Super))
            .with(Marks::SUBSCRIPT, self.position == Some(Position::Sub))
            .with(Marks::CAPS, self.in_capitals())
    }

    pub fn in_capitals(self) -> bool {
        self.capitals == Some(true)
    }

    pub fn is_hidden(self) -> bool {
        self.hidden == Some(true)
    }

    pub const fn symbol_font(self) -> Option<SymbolFont> {
        match self.font {
            Some(Font::Symbol(font)) => Some(font),
            Some(Font::Text) | None => None,
        }
    }
}

/// A posição do `style:text-position`: `super 58%`, `sub 58%` ou a altura em porcentagem.
fn position(value: &str) -> Position {
    let height = value.split_whitespace().next().unwrap_or_default();
    match height {
        "super" => Position::Super,
        "sub" => Position::Sub,
        _ if height
            .trim_end_matches('%')
            .parse::<f32>()
            .is_ok_and(|height| height > 0.0) =>
        {
            Position::Super
        }
        _ if height.starts_with('-') => Position::Sub,
        _ => Position::Baseline,
    }
}

fn family(value: &str) -> Option<SymbolFont> {
    SymbolFont::from_name(value.trim_matches(['\'', '"']))
}

/// O que um estilo de parágrafo dá a quem o usa.
#[derive(Debug, Clone, Default)]
pub struct ParagraphStyle {
    /// O nível de título; 0 é texto corrido, que desfaz o do estilo-pai.
    pub outline: Option<u8>,
    pub align: Option<Align>,
    /// O estilo de lista. Vazio, tira o parágrafo da numeração dos títulos.
    pub list: Option<Rc<str>>,
    /// A página-mestra que passa a valer a partir do parágrafo.
    pub master: Option<Rc<str>>,
    pub text: TextProps,
}

impl ParagraphStyle {
    fn read(style: Node<'_, '_>, fonts: &HashMap<&str, SymbolFont>) -> Self {
        Self {
            outline: attr(style, "default-outline-level").map(|level| level.parse().unwrap_or(0)),
            align: child_attr(style, "paragraph-properties", "text-align").map(|align| match align {
                "center" => Align::Center,
                "end" | "right" => Align::End,
                "justify" => Align::Justify,
                _ => Align::Start,
            }),
            list: attr(style, "list-style-name").map(Rc::from),
            master: attr(style, "master-page-name").map(Rc::from),
            text: text_props(style, fonts),
        }
    }

    fn or(self, below: &Self) -> Self {
        Self {
            outline: self.outline.or(below.outline),
            align: self.align.or(below.align),
            list: self.list.or_else(|| below.list.clone()),
            master: self.master.or_else(|| below.master.clone()),
            text: self.text.or(below.text),
        }
    }
}

fn text_props(style: Node<'_, '_>, fonts: &HashMap<&str, SymbolFont>) -> TextProps {
    child(style, "text-properties").map_or_else(TextProps::default, |node| TextProps::read(node, fonts))
}

/// Os estilos, por família e nome.
#[derive(Default)]
pub struct Styles {
    paragraph: HashMap<String, ParagraphStyle>,
    /// O de quem não cita estilo.
    default_paragraph: ParagraphStyle,
    text: HashMap<String, TextProps>,
    lists: HashMap<String, ListStyle>,
    /// A numeração dos títulos (`text:outline-style`).
    pub outline: Option<ListStyle>,
}

/// Um estilo como está no arquivo: ele e o nome do pai.
struct Declared<T> {
    parent: Option<String>,
    style: T,
}

impl Styles {
    /// Os estilos comuns, do `styles.xml` (`common`), com os automáticos da parte do texto
    /// (`content`) ou, sem ela, os do próprio `styles.xml`.
    pub fn read(common: Option<Node<'_, '_>>, content: Option<Node<'_, '_>>, limits: &Limits) -> Self {
        let mut styles = Self::default();
        let mut paragraph = BTreeMap::new();
        let mut text = BTreeMap::new();
        let automatic = content.or(common);
        let sections = [(common, "styles"), (automatic, "automatic-styles")];
        for (root, section) in sections {
            let Some(root) = root else {
                continue;
            };
            let fonts = child(root, "font-face-decls").map(symbol_faces).unwrap_or_default();
            for item in elements(root).filter(|node| is(*node, section)).flat_map(elements) {
                let name = attr(item, "name").unwrap_or_default().to_owned();
                let parent = attr(item, "parent-style-name").map(str::to_owned);
                match (item.tag_name().name(), attr(item, "family")) {
                    ("list-style", _) => {
                        let list = ListStyle::read(item, &fonts, limits.max_marker_chars);
                        styles.lists.insert(name, list);
                    }
                    ("outline-style", _) => {
                        styles.outline = Some(ListStyle::read(item, &fonts, limits.max_marker_chars));
                    }
                    ("default-style", Some("paragraph")) => {
                        styles.default_paragraph = ParagraphStyle::read(item, &fonts);
                    }
                    ("style", Some("paragraph")) => {
                        let style = ParagraphStyle::read(item, &fonts);
                        paragraph.insert(name, Declared { parent, style });
                    }
                    ("style", Some("text")) => {
                        let style = text_props(item, &fonts);
                        text.insert(name, Declared { parent, style });
                    }
                    _ => {}
                }
            }
        }
        let default = styles.default_paragraph.clone();
        styles.paragraph = resolve(&paragraph, ParagraphStyle::or, &default);
        styles.text = resolve(&text, |own, below| own.or(*below), &TextProps::default());
        styles
    }

    pub fn paragraph(&self, name: Option<&str>) -> &ParagraphStyle {
        name.and_then(|name| self.paragraph.get(name))
            .unwrap_or(&self.default_paragraph)
    }

    /// As propriedades de um trecho de estilo `name`, sobre as de quem o contém.
    pub fn text(&self, name: Option<&str>, base: TextProps) -> TextProps {
        name.and_then(|name| self.text.get(name))
            .map_or(base, |style| style.or(base))
    }

    pub fn list(&self, name: &str) -> Option<&ListStyle> {
        self.lists.get(name)
    }
}

/// Cada estilo de `declared` completado pelos ancestrais, até [`MAX_STYLE_CHAIN`], e por
/// `default` no fim.
fn resolve<T: Clone>(
    declared: &BTreeMap<String, Declared<T>>,
    or: impl Fn(T, &T) -> T,
    default: &T,
) -> HashMap<String, T> {
    declared
        .iter()
        .map(|(name, own)| {
            let ancestors = std::iter::successors(Some(own), |style| declared.get(style.parent.as_ref()?))
                .skip(1)
                .take(MAX_STYLE_CHAIN);
            let style = ancestors.fold(own.style.clone(), |style, ancestor| or(style, &ancestor.style));
            (name.clone(), or(style, default))
        })
        .collect()
}

/// As fontes de símbolos declaradas em `office:font-face-decls`: o nome que os estilos
/// citam pode não ser o da fonte.
fn symbol_faces<'d>(declarations: Node<'d, '_>) -> HashMap<&'d str, SymbolFont> {
    elements(declarations)
        .filter_map(|face| Some((attr(face, "name")?, attr(face, "font-family").and_then(family)?)))
        .collect()
}
