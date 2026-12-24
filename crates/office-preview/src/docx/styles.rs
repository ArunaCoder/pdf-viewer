//! Os estilos do `styles.xml`, já resolvidos: cada um com o que herda pela cadeia
//! `w:basedOn` e dos padrões do documento.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::rc::Rc;

use roxmltree::Node;

use super::toggle_on;
use crate::symbols::SymbolFont;
use crate::xml::{attr, child, child_attr, elements, is};
use crate::{Align, Marks};

/// A numeração que um parágrafo ou estilo pede. O Word herda a lista (`w:numId`) e o nível
/// (`w:ilvl`) em separado: o estilo filho pode mudar só o nível.
#[derive(Debug, Clone, Default)]
pub struct NumberingRef {
    pub num_id: Option<Rc<str>>,
    pub level: Option<u8>,
}

impl NumberingRef {
    pub fn read(properties: Node<'_, '_>) -> Self {
        child(properties, "numPr").map_or_else(Self::default, |numbering| Self {
            num_id: child_attr(numbering, "numId", "val").map(Rc::from),
            level: child_attr(numbering, "ilvl", "val").and_then(|value| value.parse().ok()),
        })
    }
}

/// A posição vertical de um trecho.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Position {
    Baseline,
    Super,
    Sub,
}

/// A fonte de um trecho, no que a prévia usa dela.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Font {
    Text,
    Symbols(SymbolFont),
}

/// O que um `w:rPr` define; `None` é o que ele deixa para quem está acima.
#[derive(Debug, Clone, Default)]
pub struct RunProps {
    bold: Option<bool>,
    italic: Option<bool>,
    strike: Option<bool>,
    double_strike: Option<bool>,
    caps: Option<bool>,
    small_caps: Option<bool>,
    hidden: Option<bool>,
    underline: Option<bool>,
    position: Option<Position>,
    font: Option<Font>,
    pub language: Option<Rc<str>>,
}

impl RunProps {
    pub fn read(properties: Node<'_, '_>) -> Self {
        let mut props = Self::default();
        for node in elements(properties) {
            match node.tag_name().name() {
                "b" => props.bold = Some(toggle_on(node)),
                "i" => props.italic = Some(toggle_on(node)),
                "strike" => props.strike = Some(toggle_on(node)),
                "dstrike" => props.double_strike = Some(toggle_on(node)),
                "caps" => props.caps = Some(toggle_on(node)),
                "smallCaps" => props.small_caps = Some(toggle_on(node)),
                "vanish" => props.hidden = Some(toggle_on(node)),
                "u" => props.underline = Some(attr(node, "val") != Some("none")),
                "vertAlign" => {
                    props.position = Some(match attr(node, "val") {
                        Some("superscript") => Position::Super,
                        Some("subscript") => Position::Sub,
                        _ => Position::Baseline,
                    });
                }
                "rFonts" => {
                    props.font = attr(node, "ascii")
                        .or_else(|| attr(node, "hAnsi"))
                        .map(font)
                        .or(props.font);
                }
                "lang" => props.language = attr(node, "val").map(Rc::from).or(props.language),
                _ => {}
            }
        }
        props
    }

    /// Estas propriedades, completadas pelas de `parent` onde não há valor.
    fn or(self, parent: &Self) -> Self {
        self.merge(parent, Option::or)
    }

    /// As de um estilo de caractere sobre as do estilo do parágrafo. Negrito, itálico e as
    /// outras liga-desliga não se somam entre os dois: ligadas em ambos, se anulam (ECMA-376
    /// parte 1, §17.7.3).
    fn over_paragraph_style(self, paragraph: &Self) -> Self {
        self.merge(paragraph, |own, below| match (own, below) {
            (Some(own), Some(below)) => Some(own != below),
            (own, below) => own.or(below),
        })
    }

    fn merge(self, below: &Self, toggle: fn(Option<bool>, Option<bool>) -> Option<bool>) -> Self {
        Self {
            bold: toggle(self.bold, below.bold),
            italic: toggle(self.italic, below.italic),
            strike: toggle(self.strike, below.strike),
            double_strike: toggle(self.double_strike, below.double_strike),
            caps: toggle(self.caps, below.caps),
            small_caps: toggle(self.small_caps, below.small_caps),
            hidden: toggle(self.hidden, below.hidden),
            underline: self.underline.or(below.underline),
            position: self.position.or(below.position),
            font: self.font.or(below.font),
            language: self.language.or_else(|| below.language.clone()),
        }
    }

    /// As marcas que estas propriedades desenham.
    pub fn marks(&self) -> Marks {
        let on = |value: Option<bool>| value.unwrap_or(false);
        Marks::default()
            .with(Marks::BOLD, on(self.bold))
            .with(Marks::ITALIC, on(self.italic))
            .with(Marks::UNDERLINE, on(self.underline))
            .with(Marks::STRIKE, on(self.strike) || on(self.double_strike))
            .with(Marks::SUPERSCRIPT, self.position == Some(Position::Super))
            .with(Marks::SUBSCRIPT, self.position == Some(Position::Sub))
            .with(Marks::CAPS, self.in_capitals())
    }

    pub fn in_capitals(&self) -> bool {
        self.caps == Some(true) || self.small_caps == Some(true)
    }

    pub fn is_hidden(&self) -> bool {
        self.hidden == Some(true)
    }

    /// A fonte de símbolos do trecho, quando não é uma fonte de texto.
    pub const fn symbol_font(&self) -> Option<SymbolFont> {
        match self.font {
            Some(Font::Symbols(font)) => Some(font),
            Some(Font::Text) | None => None,
        }
    }
}

fn font(name: &str) -> Font {
    SymbolFont::from_name(name).map_or(Font::Text, Font::Symbols)
}

/// O que um estilo de parágrafo define, com a herança resolvida.
#[derive(Debug, Clone, Default)]
pub struct ParagraphStyle {
    /// O nível de título; 0 é texto corrido, que desfaz o título do estilo-pai.
    pub heading: Option<u8>,
    pub align: Option<Align>,
    pub num_id: Option<Rc<str>>,
    pub level: Option<u8>,
    /// O estilo da cadeia que trouxe a lista: é ele que a definição da lista cita quando
    /// liga um nível a um estilo.
    pub numbered_by: Option<Rc<str>>,
    pub run: RunProps,
}

/// Um estilo como o arquivo o declara, antes da herança.
#[derive(Default)]
struct Declared {
    based_on: Option<Rc<str>>,
    style: ParagraphStyle,
}

/// Os estilos do documento.
#[derive(Default)]
pub struct Styles {
    paragraph: HashMap<String, ParagraphStyle>,
    character: HashMap<String, RunProps>,
    /// A lista (`w:numId`) de cada estilo de numeração.
    numbering: HashMap<String, Rc<str>>,
    /// O estilo do parágrafo que não cita nenhum.
    default_paragraph: ParagraphStyle,
}

impl Styles {
    /// Os estilos sob a raiz do `styles.xml`.
    pub fn read(root: Node<'_, '_>) -> Self {
        let defaults = child(root, "docDefaults").map_or_else(ParagraphStyle::default, document_defaults);
        let mut paragraph = BTreeMap::new();
        let mut character = BTreeMap::new();
        let mut numbering = HashMap::new();
        let mut default_id = None;
        for node in elements(root).filter(|node| is(*node, "style")) {
            let Some(id) = attr(node, "styleId") else {
                continue;
            };
            match attr(node, "type") {
                Some("paragraph") | None => {
                    if attr(node, "default").is_some_and(is_true) {
                        default_id = Some(id.to_owned());
                    }
                    paragraph.insert(id.to_owned(), declared(node, id));
                }
                Some("character") => {
                    character.insert(id.to_owned(), declared(node, id));
                }
                Some("numbering") => {
                    if let Some(num_id) = declared(node, id).style.num_id {
                        numbering.insert(id.to_owned(), num_id);
                    }
                }
                Some(_) => {}
            }
        }
        let paragraph = resolve(&paragraph, &defaults);
        let character = resolve(&character, &ParagraphStyle::default())
            .into_iter()
            .map(|(id, style)| (id, style.run))
            .collect();
        Self {
            default_paragraph: default_id
                .and_then(|id| paragraph.get(&id).cloned())
                .unwrap_or(defaults),
            paragraph,
            character,
            numbering,
        }
    }

    /// O estilo do parágrafo que cita `id`; sem citação, ou citando um que não existe, o
    /// padrão do documento.
    pub fn paragraph(&self, id: Option<&str>) -> &ParagraphStyle {
        id.and_then(|id| self.paragraph.get(id))
            .unwrap_or(&self.default_paragraph)
    }

    /// As propriedades de um trecho com o `w:rPr` dado, num parágrafo de estilo `paragraph`.
    pub fn run(&self, properties: Option<Node<'_, '_>>, paragraph: &RunProps) -> RunProps {
        let Some(properties) = properties else {
            return paragraph.clone();
        };
        let own = RunProps::read(properties);
        match child_attr(properties, "rStyle", "val").and_then(|id| self.character.get(id)) {
            Some(style) => own.or(&style.clone().over_paragraph_style(paragraph)),
            None => own.or(paragraph),
        }
    }

    /// A lista do estilo de numeração `id`.
    pub fn numbering(&self, id: &str) -> Option<&str> {
        self.numbering.get(id).map(Rc::as_ref)
    }
}

fn is_true(value: &str) -> bool {
    matches!(value, "1" | "true" | "on")
}

fn document_defaults(node: Node<'_, '_>) -> ParagraphStyle {
    let within = |outer: &str, inner: &str| child(node, outer).and_then(|found| child(found, inner));
    ParagraphStyle {
        align: within("pPrDefault", "pPr").and_then(alignment),
        run: within("rPrDefault", "rPr").map(RunProps::read).unwrap_or_default(),
        ..ParagraphStyle::default()
    }
}

fn declared(style: Node<'_, '_>, id: &str) -> Declared {
    let properties = child(style, "pPr");
    let numbering = properties.map(NumberingRef::read).unwrap_or_default();
    Declared {
        based_on: child_attr(style, "basedOn", "val").map(Rc::from),
        style: ParagraphStyle {
            heading: properties
                .and_then(outline_level)
                .or_else(|| child_attr(style, "name", "val").and_then(heading_from_name)),
            align: properties.and_then(alignment),
            numbered_by: numbering.num_id.is_some().then(|| Rc::from(id)),
            num_id: numbering.num_id,
            level: numbering.level,
            run: child(style, "rPr").map(RunProps::read).unwrap_or_default(),
        },
    }
}

/// Cada estilo com o que herda. A cadeia que volta a um estilo já visitado para ali.
fn resolve(declared: &BTreeMap<String, Declared>, defaults: &ParagraphStyle) -> HashMap<String, ParagraphStyle> {
    let mut resolved: HashMap<String, ParagraphStyle> = HashMap::new();
    for id in declared.keys() {
        let mut chain = Vec::new();
        let mut visited = HashSet::new();
        let mut next = Some(id.as_str());
        while let Some(current) = next.filter(|current| !resolved.contains_key(*current) && visited.insert(*current)) {
            let Some(style) = declared.get(current) else {
                break;
            };
            chain.push((current, &style.style));
            next = style.based_on.as_deref();
        }
        let mut inherited = next.and_then(|parent| resolved.get(parent)).unwrap_or(defaults).clone();
        for (id, own) in chain.into_iter().rev() {
            inherited = inherit(own, &inherited);
            resolved.insert(id.to_owned(), inherited.clone());
        }
    }
    resolved
}

fn inherit(own: &ParagraphStyle, parent: &ParagraphStyle) -> ParagraphStyle {
    let own = own.clone();
    ParagraphStyle {
        heading: own.heading.or(parent.heading),
        align: own.align.or(parent.align),
        level: own.level.or(parent.level),
        numbered_by: own.numbered_by.or_else(|| parent.numbered_by.clone()),
        num_id: own.num_id.or_else(|| parent.num_id.clone()),
        run: own.run.or(&parent.run),
    }
}

/// O nível de título do `w:outlineLvl`, que conta de 0 e usa 9 para texto corrido; aqui, de
/// 1, com 0 para texto corrido.
pub fn outline_level(properties: Node<'_, '_>) -> Option<u8> {
    let level = child_attr(properties, "outlineLvl", "val")?.parse::<u8>().ok()?;
    Some(if level < 9 { level.saturating_add(1).min(6) } else { 0 })
}

/// O nível de título pelo nome do estilo, que o Word grava em inglês em qualquer idioma
/// (`heading 1`, `Title`).
fn heading_from_name(name: &str) -> Option<u8> {
    let name = name.to_ascii_lowercase();
    if name == "title" {
        return Some(1);
    }
    let level = name.strip_prefix("heading ")?.parse::<u8>().ok()?;
    (1..=9).contains(&level).then(|| level.min(6))
}

pub fn alignment(properties: Node<'_, '_>) -> Option<Align> {
    child_attr(properties, "jc", "val").map(|value| match value {
        "center" => Align::Center,
        "right" | "end" => Align::End,
        "both" | "distribute" | "lowKashida" | "mediumKashida" | "highKashida" | "thaiDistribute" => Align::Justify,
        _ => Align::Start,
    })
}
