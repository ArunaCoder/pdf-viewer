//! As listas do `.odt`: os níveis de cada estilo de lista e os contadores.
//!
//! No ODF a lista é um elemento, e a contagem segue a árvore dos itens (ISO/IEC 26300
//! §5.3). Onde a norma não diz o que fazer, vale o que o `LibreOffice`, que é quem grava o
//! formato, mostra; onde os dois divergem, o contador fica marcado como incerto, e o item
//! sai sem número.

use std::collections::HashMap;
use std::rc::Rc;

use roxmltree::Node;

use super::styles::Styles;
use crate::MarkerGap;
use crate::numbering::{NumberFormat, Numbered};
use crate::sink::first_chars;
use crate::symbols::{SymbolFont, bullet};
use crate::xml::{attr, child, elements, is, number_attr};

/// Os níveis de lista do ODF (`text:level` de 1 a 10).
const LEVELS: usize = 10;

/// Um nível de um estilo de lista.
struct Level {
    format: NumberFormat,
    prefix: String,
    suffix: String,
    /// O molde do marcador (`%1%.%2%`), que o `LibreOffice` grava e usa no lugar do prefixo,
    /// do sufixo e da quantidade de níveis.
    pattern: Option<String>,
    /// Quantos níveis o marcador mostra (`1.2.`).
    display: usize,
    start: u32,
    /// Numeração jurídica: os níveis citados no marcador saem em algarismos arábicos.
    is_legal: bool,
    gap: MarkerGap,
    bullet: String,
    /// O estilo de caractere do marcador.
    text_style: Option<String>,
}

impl Level {
    fn read(node: Node<'_, '_>, fonts: &HashMap<&str, SymbolFont>, max_marker_chars: usize) -> Self {
        let is_numbered = is(node, "list-level-style-number") || is(node, "outline-level-style");
        let repeats_letters = attr(node, "num-letter-sync") == Some("true");
        // Um caractere a mais que o teto: é o que deixa ver que o texto foi cortado.
        let text = |name: &str| attr(node, name).map(|text| first_chars(text, max_marker_chars + 1).to_owned());
        let label = child(node, "list-level-properties").and_then(|node| child(node, "list-level-label-alignment"));
        let font = child(node, "text-properties").and_then(|node| {
            let name = attr(node, "font-name").or_else(|| attr(node, "font-family"))?;
            fonts
                .get(name)
                .copied()
                .or_else(|| SymbolFont::from_name(name.trim_matches(['\'', '"'])))
        });
        Self {
            format: if is_numbered {
                NumberFormat::from_odf(attr(node, "num-format").unwrap_or_default(), repeats_letters)
            } else {
                NumberFormat::Bullet
            },
            prefix: text("num-prefix").unwrap_or_default(),
            suffix: text("num-suffix").unwrap_or_default(),
            pattern: text("num-list-format"),
            display: attr(node, "display-levels")
                .and_then(|levels| levels.parse().ok())
                .unwrap_or(1),
            start: number_attr(node, "start-value").unwrap_or(1),
            is_legal: attr(node, "is-legal") == Some("true"),
            gap: match label.and_then(|node| attr(node, "label-followed-by")) {
                Some("space") => MarkerGap::Space,
                Some("nothing") => MarkerGap::None,
                _ => MarkerGap::Tab,
            },
            bullet: bullet(attr(node, "bullet-char").unwrap_or("•"), font),
            text_style: attr(node, "style-name").map(str::to_owned),
        }
    }
}

/// Um estilo de lista.
pub struct ListStyle {
    /// Os níveis, contados de 0.
    levels: HashMap<usize, Level>,
    /// Se todos os níveis dividem um contador só.
    is_consecutive: bool,
}

impl ListStyle {
    pub fn read(style: Node<'_, '_>, fonts: &HashMap<&str, SymbolFont>, max_marker_chars: usize) -> Self {
        let levels = elements(style)
            .filter_map(|node| {
                let index = attr(node, "level")?.parse::<usize>().ok()?.checked_sub(1)?;
                (index < LEVELS).then(|| (index, Level::read(node, fonts, max_marker_chars)))
            })
            .collect();
        Self {
            levels,
            is_consecutive: attr(style, "consecutive-numbering") == Some("true"),
        }
    }

    /// Se um item do nível `index` sai com número.
    pub fn numbers(&self, index: usize) -> bool {
        self.levels
            .get(&index)
            .is_some_and(|level| !matches!(level.format, NumberFormat::None | NumberFormat::Bullet))
    }

    fn start(&self, index: usize) -> u32 {
        self.levels.get(&index).map_or(1, |level| level.start)
    }

    /// O marcador de um item do nível `index`.
    fn write(&self, index: usize, counts: &Counts, styles: &Styles) -> Numbered {
        let Some(level) = self.levels.get(&index) else {
            return Numbered::Unknown;
        };
        let text = match (level.format, &level.pattern) {
            (NumberFormat::Bullet, _) => Some(level.bullet.clone()),
            // Sem número, o que o cerca continua: é como se escreve "Parágrafo único.".
            (NumberFormat::None, _) => Some(format!("{}{}", level.prefix, level.suffix)),
            (_, Some(pattern)) => self.fill(pattern, level, counts),
            _ => self
                .number(index, level, counts)
                .map(|number| format!("{}{number}{}", level.prefix, level.suffix)),
        };
        let in_capitals = styles
            .text(level.text_style.as_deref(), super::styles::TextProps::default())
            .in_capitals();
        match text {
            None => Numbered::Unknown,
            Some(text) if text.is_empty() => Numbered::Plain,
            Some(text) if in_capitals => Numbered::Label(text.to_uppercase(), level.gap),
            Some(text) => Numbered::Label(text, level.gap),
        }
    }

    /// Os contadores dos últimos níveis até `index`, quantos `level` mostra, separados por
    /// ponto.
    fn number(&self, index: usize, level: &Level, counts: &Counts) -> Option<String> {
        let first = (index + 1).checked_sub(level.display.max(1))?;
        let numbers = (first..=index)
            .map(|shown| self.count(shown, level, counts))
            .collect::<Option<Vec<_>>>()?;
        Some(numbers.join("."))
    }

    /// O contador do nível `index`, no marcador de `level`.
    fn count(&self, index: usize, level: &Level, counts: &Counts) -> Option<String> {
        let count = counts.get(index).filter(|count| count.certain)?;
        match self.levels.get(&index)?.format {
            // O nível sem número citado por outro: a norma não diz o que fica no lugar.
            NumberFormat::None => None,
            format => format.legal(level.is_legal).render(count.value, None),
        }
    }

    /// `pattern` com cada `%1%` … `%10%` trocado pelo contador do nível. O texto que segue um
    /// nível sem número some com ele, até o próximo contador.
    fn fill(&self, pattern: &str, level: &Level, counts: &Counts) -> Option<String> {
        let mut out = String::new();
        let mut skips = false;
        let mut rest = pattern;
        while let Some((before, after)) = rest.split_once('%') {
            if !skips {
                out.push_str(before);
            }
            let placeholder = after.split_once('%').and_then(|(digits, tail)| {
                let index = digits.parse::<usize>().ok()?.checked_sub(1)?;
                Some((index, tail))
            });
            let Some((index, tail)) = placeholder else {
                if !skips {
                    out.push('%');
                }
                rest = after;
                continue;
            };
            skips = self.levels.get(&index)?.format == NumberFormat::None;
            if !skips {
                out.push_str(&self.count(index, level, counts)?);
            }
            rest = tail;
        }
        if !skips {
            out.push_str(rest);
        }
        Some(out)
    }
}

/// Um contador e se dá para confiar nele.
#[derive(Debug, Clone, Copy)]
struct Count {
    value: u32,
    certain: bool,
}

/// Os contadores de uma lista, um por nível.
#[derive(Debug, Clone, Default)]
pub struct Counts {
    levels: [Option<Count>; LEVELS],
    /// O último número dado, em qualquer nível.
    last: Option<u32>,
    /// O texto em que a lista está: o corpo, ou uma caixa ou nota dele.
    story: usize,
}

impl Counts {
    fn get(&self, index: usize) -> Option<Count> {
        self.levels.get(index).copied().flatten()
    }

    /// Se o nível `index` já teve item.
    pub fn has_started(&self, index: usize) -> bool {
        self.get(index).is_some()
    }

    /// Dá valor aos níveis acima de `index` que ainda não tiveram item: o inicial, que passa
    /// a valer como usado.
    pub fn imply_above(&mut self, style: Option<&ListStyle>, index: usize) {
        for (above, count) in self.levels.iter_mut().enumerate().take(index) {
            count.get_or_insert(Count {
                value: style.map_or(1, |style| style.start(above)),
                certain: true,
            });
        }
    }

    /// Conta um item do nível `index` e devolve o marcador dele. `forced` é o número que o
    /// próprio item pede.
    pub fn advance(&mut self, style: &ListStyle, index: usize, forced: Option<u32>, styles: &Styles) -> Numbered {
        self.imply_above(Some(style), index);
        let next = |count: Count| Count {
            value: count.value.saturating_add(1),
            ..count
        };
        let natural = match self.last {
            Some(last) if style.is_consecutive => Some(Count {
                value: last.saturating_add(1),
                certain: true,
            }),
            _ => self.get(index).map(next),
        };
        let count = forced
            .map(|value| Count { value, certain: true })
            .or(natural)
            .unwrap_or_else(|| Count {
                value: style.start(index),
                certain: true,
            });
        self.last = Some(count.value);
        self.restart_from(index + 1);
        if let Some(slot) = self.levels.get_mut(index) {
            *slot = Some(count);
        }
        style.write(index, self, styles)
    }

    /// Os níveis de `index` para baixo voltam ao começo.
    pub fn restart_from(&mut self, index: usize) {
        for count in self.levels.iter_mut().skip(index) {
            *count = None;
        }
    }

    /// Dali em diante os contadores do nível `index` para baixo não são confiáveis.
    pub fn blur(&mut self, index: usize) {
        for count in self.levels.iter_mut().skip(index).flatten() {
            count.certain = false;
        }
    }
}

/// As listas do documento, na ordem em que aparecem.
#[derive(Default)]
pub struct Lists {
    all: Vec<Counts>,
    by_id: HashMap<String, usize>,
    /// A última lista do texto em leitura e o estilo dela.
    last: Option<(usize, Option<Rc<str>>)>,
    /// O texto em leitura; 0 é o corpo.
    story: usize,
    /// Quantos textos à parte já foram abertos.
    opened_stories: usize,
}

/// A lista aberta para um `text:list` do nível mais alto.
pub struct Opened {
    pub index: usize,
    /// Se ela continua a contagem de outra.
    pub is_continued: bool,
}

impl Lists {
    /// Abre a lista `node`, que declara o estilo `style`.
    ///
    /// Ela continua a que `text:continue-list` cita ou, com `text:continue-numbering`, a
    /// anterior, se for do mesmo estilo. Sem isso, começa do início.
    pub fn open(&mut self, node: Node<'_, '_>, style: Option<&Rc<str>>) -> Opened {
        let cited = attr(node, "continue-list").and_then(|id| self.by_id.get(id).copied());
        let previous = self
            .last
            .as_ref()
            .filter(|_| attr(node, "continue-numbering") == Some("true"))
            .filter(|(_, last)| last.as_ref() == style)
            .map(|(index, _)| *index);
        let continued = cited.or(previous);
        let index = continued.unwrap_or_else(|| {
            self.all.push(Counts {
                story: self.story,
                ..Counts::default()
            });
            self.all.len() - 1
        });
        let story = self.story;
        if let Some(counts) = self.counts(index).filter(|counts| counts.story != story) {
            counts.blur(0);
        }
        if let Some(id) = attr(node, "id") {
            self.by_id.insert(id.to_owned(), index);
        }
        self.last = Some((index, style.cloned()));
        Opened {
            index,
            is_continued: continued.is_some(),
        }
    }

    pub fn counts(&mut self, index: usize) -> Option<&mut Counts> {
        self.all.get_mut(index)
    }

    /// Entra num texto à parte — uma caixa, uma nota —, cujas listas não continuam as de
    /// fora. Devolve o que [`Lists::leave`] precisa para voltar.
    pub const fn enter(&mut self) -> Outer {
        let outer = Outer {
            last: self.last.take(),
            story: self.story,
        };
        self.opened_stories += 1;
        self.story = self.opened_stories;
        outer
    }

    pub fn leave(&mut self, outer: Outer) {
        self.last = outer.last;
        self.story = outer.story;
    }

    /// Se a leitura está no corpo, e não num texto à parte.
    pub const fn in_body(&self) -> bool {
        self.story == 0
    }
}

/// O estado do texto de fora enquanto se lê um de dentro.
pub struct Outer {
    last: Option<(usize, Option<Rc<str>>)>,
    story: usize,
}
