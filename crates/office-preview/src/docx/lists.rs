//! As listas do `numbering.xml` e os contadores que dão número a cada item.
//!
//! O número de um item não está no arquivo: sai da ordem dos parágrafos e das regras da
//! lista. As regras daqui são as da ECMA-376 parte 1, §17.9; onde ela e os editores
//! divergem — e o mesmo documento mostraria um número em cada programa —, o contador fica
//! marcado como incerto, e o item sai sem número até a contagem voltar a um valor seguro.

use std::collections::{HashMap, HashSet};
use std::rc::Rc;

use roxmltree::Node;

use super::styles::{ParagraphStyle, RunProps, Styles};
use super::{alternate, toggle_on};
use crate::MarkerGap;
use crate::numbering::{NumberFormat, Numbered};
use crate::sink::first_chars;
use crate::symbols::bullet;
use crate::xml::{attr, child, child_attr, elements, is, number_attr};

/// Os níveis de lista do Word (`w:ilvl` de 0 a 8).
const LEVELS: usize = 9;

/// Um nível de uma lista.
struct Level {
    format: NumberFormat,
    /// O molde do marcador, com `%1` … `%9` no lugar dos contadores (`%1.%2.`).
    text: String,
    start: u32,
    /// Depois de qual nível, contado de 1, este recomeça; 0 é nunca, e a ausência, depois de
    /// qualquer um acima.
    restart: Option<usize>,
    /// Numeração jurídica: os níveis citados no molde saem em algarismos arábicos.
    legal: bool,
    gap: MarkerGap,
    /// O estilo de parágrafo ligado a este nível.
    style: Option<String>,
    run: RunProps,
}

impl Level {
    fn read(node: Node<'_, '_>, max_marker_chars: usize) -> Self {
        let run = child(node, "rPr").map(RunProps::read).unwrap_or_default();
        let format = number_format(node);
        let text = child_attr(node, "lvlText", "val").unwrap_or_default();
        Self {
            text: if format == NumberFormat::Bullet {
                bullet(text, run.symbol_font())
            } else {
                // Um caractere a mais que o teto: é o que deixa ver que o molde foi cortado.
                first_chars(text, max_marker_chars + 1).to_owned()
            },
            format,
            // Sem `w:start` a contagem começa do zero (§17.9.25).
            start: child(node, "start")
                .and_then(|start| number_attr(start, "val"))
                .unwrap_or(0),
            restart: child(node, "lvlRestart")
                .and_then(|restart| number_attr(restart, "val"))
                .and_then(|value| usize::try_from(value).ok()),
            legal: child(node, "isLgl").is_some_and(toggle_on),
            gap: match child_attr(node, "suff", "val") {
                Some("space") => MarkerGap::Space,
                Some("nothing") => MarkerGap::None,
                _ => MarkerGap::Tab,
            },
            style: child_attr(node, "pStyle", "val").map(str::to_owned),
            run,
        }
    }

    /// Se este nível volta ao começo quando aparece um item do nível `used`, acima dele.
    const fn restarts_after(&self, used: usize) -> bool {
        match self.restart {
            Some(limit) => used < limit,
            None => true,
        }
    }

    /// O formato em que o contador de `shown`, um nível citado no molde, sai neste nível.
    const fn format_of(&self, shown: &Self) -> NumberFormat {
        match shown.format {
            // Os zeros à esquerda são algarismos arábicos: `Seção 1.01` é numeração jurídica.
            format @ (NumberFormat::Padded(_) | NumberFormat::None | NumberFormat::Unknown) => format,
            _ if self.legal => NumberFormat::Decimal,
            format => format,
        }
    }
}

/// O formato de número do nível. O personalizado vem num `mc:AlternateContent`, com o
/// decimal de substituto para quem não o conhece.
fn number_format(level: Node<'_, '_>) -> NumberFormat {
    child(level, "numFmt")
        .or_else(|| child(level, "AlternateContent").and_then(|node| child(alternate(node)?, "numFmt")))
        .map_or(NumberFormat::Decimal, |node| {
            NumberFormat::from_word(attr(node, "val").unwrap_or_default(), attr(node, "format"))
        })
}

/// O que uma lista (`w:num`) muda num nível da definição que ela usa.
#[derive(Default)]
struct LevelOverride {
    start: Option<u32>,
    level: Option<Level>,
}

/// Uma lista: a definição abstrata que ela usa e o que muda nela.
struct List {
    abstract_id: Rc<str>,
    overrides: HashMap<usize, LevelOverride>,
}

/// Uma definição abstrata de lista.
struct AbstractList {
    levels: HashMap<usize, Level>,
    /// O estilo de numeração que esta definição implementa.
    implements: Option<String>,
    /// O estilo de numeração onde estão os níveis, quando não é aqui.
    follows: Option<String>,
}

/// As listas do `numbering.xml`.
#[derive(Default)]
pub struct Numbering {
    lists: HashMap<String, List>,
    abstracts: HashMap<Rc<str>, AbstractList>,
    /// A definição que traz os níveis de cada uma que só cita um estilo de numeração.
    resolved: HashMap<Rc<str>, Rc<str>>,
}

impl Numbering {
    /// As listas sob a raiz do `numbering.xml`. O molde do marcador é cortado pouco acima de
    /// `max_marker_chars`: ele é repetido em cada item.
    pub fn read(root: Node<'_, '_>, styles: &Styles, max_marker_chars: usize) -> Self {
        let mut numbering = Self::default();
        for node in elements(root) {
            if is(node, "num") {
                if let (Some(id), Some(abstract_id)) = (attr(node, "numId"), child_attr(node, "abstractNumId", "val")) {
                    let list = List {
                        abstract_id: Rc::from(abstract_id),
                        overrides: overrides(node, max_marker_chars),
                    };
                    numbering.lists.insert(id.to_owned(), list);
                }
            } else if is(node, "abstractNum")
                && let Some(id) = attr(node, "abstractNumId")
            {
                let definition = AbstractList {
                    levels: levels(node, max_marker_chars),
                    implements: child_attr(node, "styleLink", "val").map(str::to_owned),
                    follows: child_attr(node, "numStyleLink", "val").map(str::to_owned),
                };
                numbering.abstracts.insert(Rc::from(id), definition);
            }
        }
        numbering.follow_styles(styles);
        numbering
    }

    fn follow_styles(&mut self, styles: &Styles) {
        let implementers: HashMap<&str, &Rc<str>> = self
            .abstracts
            .iter()
            .filter_map(|(id, definition)| Some((definition.implements.as_deref()?, id)))
            .collect();
        self.resolved = self
            .abstracts
            .iter()
            .filter_map(|(id, definition)| {
                let style = definition.follows.as_deref()?;
                let by_style = || Some(&self.lists.get(styles.numbering(style)?)?.abstract_id);
                let target = implementers.get(style).copied().or_else(by_style)?;
                Some((Rc::clone(id), Rc::clone(target)))
            })
            .collect();
    }

    /// Se a lista `num_id` existe. O Word ignora a numeração que cita uma inexistente.
    pub fn contains(&self, num_id: &str) -> bool {
        self.lists.contains_key(num_id)
    }

    /// O nível em que um parágrafo entra na lista, e se ele é certo.
    ///
    /// O nível declarado no próprio parágrafo vale. O que vem do estilo tem duas fontes — o
    /// `w:ilvl` do estilo e o nível que a lista liga a ele —, que o Word mantém iguais; num
    /// arquivo em que divergem, cada editor segue uma.
    pub fn level(
        &self,
        own: &super::styles::NumberingRef,
        style: &ParagraphStyle,
        style_id: Option<&str>,
    ) -> (u8, bool) {
        if let Some(level) = own.level {
            return (level, true);
        }
        let inherited = style.level;
        if own.num_id.is_some() {
            return (0, inherited.unwrap_or(0) == 0);
        }
        let linked = [style_id, style.numbered_by.as_deref()]
            .into_iter()
            .flatten()
            .find_map(|id| self.level_of_style(style.num_id.as_deref()?, id));
        match linked {
            Some(linked) => (linked, inherited.unwrap_or(0) == linked),
            None => (inherited.unwrap_or(0), true),
        }
    }

    fn level_of_style(&self, num_id: &str, style: &str) -> Option<u8> {
        let list = self.lists.get(num_id)?;
        (0..LEVELS)
            .find(|index| {
                self.definition(list, *index)
                    .is_some_and(|level| level.style.as_deref() == Some(style))
            })
            .and_then(|index| u8::try_from(index).ok())
    }

    /// A definição abstrata que traz os níveis de `list`.
    fn source<'n>(&'n self, list: &'n List) -> &'n Rc<str> {
        self.resolved.get(&list.abstract_id).unwrap_or(&list.abstract_id)
    }

    /// A definição abstrata que traz os níveis da lista `num_id`.
    pub fn source_of(&self, num_id: &str) -> Option<&Rc<str>> {
        self.lists.get(num_id).map(|list| self.source(list))
    }

    fn definition<'n>(&'n self, list: &'n List, index: usize) -> Option<&'n Level> {
        list.overrides
            .get(&index)
            .and_then(|change| change.level.as_ref())
            .or_else(|| self.abstracts.get(self.source(list))?.levels.get(&index))
    }
}

fn levels(parent: Node<'_, '_>, max_marker_chars: usize) -> HashMap<usize, Level> {
    elements(parent)
        .filter(|node| is(*node, "lvl"))
        .filter_map(|node| Some((level_index(node)?, Level::read(node, max_marker_chars))))
        .collect()
}

fn overrides(list: Node<'_, '_>, max_marker_chars: usize) -> HashMap<usize, LevelOverride> {
    elements(list)
        .filter(|node| is(*node, "lvlOverride"))
        .filter_map(|node| {
            let change = LevelOverride {
                start: child(node, "startOverride").and_then(|start| number_attr(start, "val")),
                level: child(node, "lvl").map(|level| Level::read(level, max_marker_chars)),
            };
            Some((level_index(node)?, change))
        })
        .collect()
}

fn level_index(node: Node<'_, '_>) -> Option<usize> {
    let index = usize::try_from(number_attr(node, "ilvl")?).ok()?;
    (index < LEVELS).then_some(index)
}

/// Um contador e o quanto se pode confiar nele.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Count {
    value: u32,
    /// Se a regra e os editores chegam ao mesmo valor.
    certain: bool,
    /// O nível ainda não teve item: ele só aparece no molde de um mais fundo, com o valor
    /// inicial.
    implied: bool,
}

impl Count {
    const fn certain(value: u32) -> Self {
        Self {
            value,
            certain: true,
            implied: false,
        }
    }

    /// O contador `value`, que outra leitura da regra poria em `other`.
    const fn unless(value: u32, other: u32) -> Self {
        Self {
            value,
            certain: value == other,
            implied: false,
        }
    }
}

/// A contagem em andamento de uma definição abstrata, que todas as listas dela dividem.
struct Running {
    counts: [Option<Count>; LEVELS],
    /// As listas já usadas e os níveis em que cada uma já aplicou o seu recomeço.
    applied: HashMap<Rc<str>, HashSet<usize>>,
    /// A definição do último item contado. Duas que seguem o mesmo estilo de numeração podem
    /// ser uma lista só ou duas, conforme o editor.
    entered_by: Rc<str>,
}

/// Os contadores de um texto do documento: o corpo, uma nota, uma caixa de texto. O Word
/// conta cada um à parte.
#[derive(Default)]
pub struct Counters(HashMap<Rc<str>, Running>);

impl Counters {
    /// As definições de lista usadas até aqui.
    pub fn used(&self) -> impl Iterator<Item = &Rc<str>> {
        self.0.keys()
    }

    pub fn has_used(&self, source: &str) -> bool {
        self.0.contains_key(source)
    }

    /// Conta um item da lista `num_id` no nível `level` e devolve o marcador dele. `run` são
    /// as propriedades da marca do parágrafo, que o marcador herda.
    pub fn advance(&mut self, numbering: &Numbering, num_id: &Rc<str>, level: u8, run: &RunProps) -> Numbered {
        let index = usize::from(level);
        let Some(list) = numbering.lists.get(&**num_id).filter(|_| index < LEVELS) else {
            return Numbered::Unknown;
        };
        let running = self.running(numbering, list);
        let first_use = !running.applied.contains_key(num_id);
        let start = |index: usize| list.overrides.get(&index).and_then(|change| change.start);
        let own_start = |index: usize| numbering.definition(list, index).map_or(0, |level| level.start);
        for above in 0..index {
            let forced = start(above);
            let count = running.counts.get_mut(above);
            match count {
                Some(Some(count)) => {
                    // A lista chega já num nível fundo, e pede recomeço no de cima: há
                    // editor que o aplica e editor que o ignora.
                    if first_use && forced.is_some_and(|forced| forced != count.value) {
                        count.certain = false;
                    }
                }
                Some(slot) => {
                    *slot = Some(Count {
                        implied: true,
                        ..Count::certain(forced.unwrap_or_else(|| own_start(above)))
                    });
                }
                None => {}
            }
        }
        let natural = match running.counts.get(index).copied().flatten() {
            // Um nível que só apareceu no molde dos mais fundos: há editor que o conta como
            // usado e editor que não.
            Some(count) if count.implied => Count::unless(count.value.saturating_add(1), count.value),
            Some(count) => Count {
                value: count.value.saturating_add(1),
                ..count
            },
            None => Count::unless(start(index).unwrap_or_else(|| own_start(index)), own_start(index)),
        };
        let applied = running.applied.entry(Rc::clone(num_id)).or_default();
        let count = match start(index) {
            Some(forced) if applied.insert(index) => {
                if first_use || (natural.certain && natural.value == forced) {
                    Count::certain(forced)
                } else {
                    Count {
                        certain: false,
                        ..Count::certain(forced)
                    }
                }
            }
            _ => natural,
        };
        if let Some(slot) = running.counts.get_mut(index) {
            *slot = Some(count);
        }
        running.restart_below(index, |deeper| numbering.definition(list, deeper));
        numbering.definition(list, index).map_or(Numbered::Unknown, |level| {
            write_marker(level, run, |shown| {
                let count = running.counts.get(shown).copied().flatten()?;
                let other = numbering.definition(list, shown)?;
                // O nível sem número citado por outro: cada editor deixa de um jeito os
                // sinais que o cercavam.
                let is_blank = shown != index && other.format == NumberFormat::None;
                (!is_blank).then_some((other, count))
            })
        })
    }

    /// Conta um item que os editores podem ou não contar: dali em diante os números da lista
    /// são incertos, do nível dele para baixo, até um recomeço.
    pub fn blur(&mut self, numbering: &Numbering, num_id: &Rc<str>, level: u8) {
        let index = usize::from(level);
        let Some(list) = numbering.lists.get(&**num_id) else {
            return;
        };
        let before = self.running(numbering, list).counts;
        self.advance(numbering, num_id, level, &RunProps::default());
        let counts = &mut self.running(numbering, list).counts;
        for (count, before) in counts.iter_mut().zip(before).skip(index) {
            *count = count.or(before).map(|count| Count {
                certain: false,
                ..count
            });
        }
    }

    /// Conta um item cujo nível não se sabe: nenhum contador da lista é confiável depois.
    pub fn blur_all(&mut self, numbering: &Numbering, num_id: &Rc<str>, level: u8) {
        self.advance(numbering, num_id, level, &RunProps::default());
        if let Some(list) = numbering.lists.get(&**num_id) {
            for count in &mut self.running(numbering, list).counts {
                *count = Some(Count {
                    certain: false,
                    ..count.unwrap_or(Count::certain(0))
                });
            }
        }
    }

    fn running(&mut self, numbering: &Numbering, list: &List) -> &mut Running {
        let source = numbering.source(list);
        let running = self.0.entry(Rc::clone(source)).or_insert_with(|| Running {
            counts: [None; LEVELS],
            applied: HashMap::new(),
            entered_by: Rc::clone(&list.abstract_id),
        });
        if running.entered_by != list.abstract_id {
            running.entered_by = Rc::clone(&list.abstract_id);
            for count in running.counts.iter_mut().flatten() {
                count.certain = false;
            }
        }
        running
    }
}

impl Running {
    fn restart_below<'n>(&mut self, index: usize, definition: impl Fn(usize) -> Option<&'n Level>) {
        for (deeper, count) in self.counts.iter_mut().enumerate().skip(index + 1) {
            if definition(deeper).is_none_or(|level| level.restarts_after(index)) {
                *count = None;
            }
        }
    }
}

/// O marcador pelo molde de `level`: cada `%n` vira o contador do nível `n`, no formato
/// desse nível (`%1.%2` → `3.b`).
fn write_marker<'n>(level: &Level, run: &RunProps, shown: impl Fn(usize) -> Option<(&'n Level, Count)>) -> Numbered {
    if level.run.is_hidden() {
        return Numbered::Plain;
    }
    let text = if level.format == NumberFormat::Bullet {
        Some(level.text.clone())
    } else {
        let language = level.run.language.as_deref().or(run.language.as_deref());
        fill(&level.text, |index| {
            let (other, count) = shown(index).filter(|(_, count)| count.certain)?;
            level.format_of(other).render(count.value, language)
        })
    };
    match text {
        None => Numbered::Unknown,
        Some(text) if text.is_empty() => Numbered::Plain,
        Some(text) if level.run.in_capitals() || run.in_capitals() => Numbered::Label(text.to_uppercase(), level.gap),
        Some(text) => Numbered::Label(text, level.gap),
    }
}

/// `text` com cada `%1` … `%9` trocado por `number` do nível, contado de 0.
fn fill(text: &str, number: impl Fn(usize) -> Option<String>) -> Option<String> {
    let mut out = String::new();
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        let digit = chars
            .peek()
            .and_then(|next| next.to_digit(10))
            .filter(|digit| *digit > 0);
        match digit
            .filter(|_| c == '%')
            .and_then(|digit| usize::try_from(digit - 1).ok())
        {
            Some(index) => {
                chars.next();
                out.push_str(&number(index)?);
            }
            None => out.push(c),
        }
    }
    Some(out)
}
