//! Onde os leitores dos dois formatos depositam o que leem: aqui ficam os tetos de texto,
//! de blocos e de profundidade, e as imagens, conferidas e sem repetição.

use std::collections::HashMap;

use crate::archive::Archive;
use crate::numbering::Numbered;
use crate::symbols::{SymbolFont, is_private};
use crate::{
    Block, Cell, Footnote, Format, Image, ImageType, Inline, Limits, Marker, MarkerGap, Marks, Notes, Omission,
    PageRegion, Preview, Row,
};

/// Quantos caracteres a marca de algo omitido desconta do teto de texto. Ela ocupa lugar na
/// tela como um texto curto, e um documento só de objetos omitidos também precisa de fim.
const OMISSION_CHARS: usize = 16;

/// Quanto se lê do endereço de um link — os navegadores param perto disto —, para o mesmo
/// endereço enorme não custar de novo a cada citação.
const MAX_TARGET_CHARS: usize = 2_048;

/// Quanto se mostra dele: o começo é que diz de quem é o site.
const MAX_SHOWN_TARGET_CHARS: usize = 200;

/// A prévia em construção.
pub struct Sink {
    /// Os avisos, que os leitores também alimentam.
    pub notes: Notes,
    images: Vec<Image>,
    /// A posição de cada parte de imagem já lida; `None` é a que não entra.
    by_path: HashMap<String, Option<usize>>,
    left: Budget,
    max_depth: usize,
    max_images: usize,
    max_image_bytes: u64,
    max_marker_chars: usize,
    exhausted: bool,
    /// Se um pedaço do meio do documento ficou de fora. Dali em diante nenhum contador de
    /// lista é confiável: o que faltou podia ter itens numerados.
    has_gap: bool,
}

/// O que ainda cabe na prévia ou, com o mesmo formato, o que um pedaço dela ocupa.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
struct Budget {
    blocks: usize,
    cells: usize,
    inlines: usize,
    text: usize,
    image_uses: usize,
}

impl Budget {
    const BLOCK: Self = Self {
        blocks: 1,
        cells: 0,
        inlines: 0,
        text: 0,
        image_uses: 0,
    };

    fn without(self, cost: Self) -> Option<Self> {
        Some(Self {
            blocks: self.blocks.checked_sub(cost.blocks)?,
            cells: self.cells.checked_sub(cost.cells)?,
            inlines: self.inlines.checked_sub(cost.inlines)?,
            text: self.text.checked_sub(cost.text)?,
            image_uses: self.image_uses.checked_sub(cost.image_uses)?,
        })
    }

    const fn add(&mut self, other: Self) {
        self.blocks += other.blocks;
        self.cells += other.cells;
        self.inlines += other.inlines;
        self.text += other.text;
        self.image_uses += other.image_uses;
    }
}

impl Sink {
    pub fn new(limits: &Limits) -> Self {
        Self {
            notes: Notes::default(),
            images: Vec::new(),
            by_path: HashMap::new(),
            left: Budget {
                blocks: limits.max_blocks,
                cells: limits.max_cells,
                inlines: limits.max_inlines,
                text: limits.max_text_chars,
                image_uses: limits.max_image_uses,
            },
            max_depth: limits.max_depth,
            max_images: limits.max_images,
            max_image_bytes: limits.max_image_bytes,
            max_marker_chars: limits.max_marker_chars,
            exhausted: false,
            has_gap: false,
        }
    }

    /// Se a travessia ainda pode descer a `depth`; abaixo do teto, o conteúdo fica de fora e
    /// a prévia sai marcada como cortada.
    pub const fn descend(&mut self, depth: usize) -> bool {
        if depth > self.max_depth {
            self.notes.truncated = true;
            self.has_gap = true;
            return false;
        }
        true
    }

    /// Se um teto acabou: a prévia para ali, e nada mais entra.
    pub const fn is_exhausted(&self) -> bool {
        self.exhausted
    }

    /// Reserva um bloco; `false` quando o teto de blocos acabou.
    pub fn take_block(&mut self) -> bool {
        self.take(Budget::BLOCK)
    }

    /// Reserva uma célula de tabela.
    pub fn take_cell(&mut self) -> bool {
        self.take(Budget {
            cells: 1,
            ..Budget::default()
        })
    }

    fn take(&mut self, cost: Budget) -> bool {
        match self.left.without(cost) {
            Some(left) if !self.exhausted => {
                self.left = left;
                true
            }
            _ => {
                self.exhausted = true;
                self.notes.truncated = true;
                false
            }
        }
    }

    /// `times` cópias de `row`, ou quantas os tetos deixarem: cada cópia custa o que ela
    /// contém, menos a primeira, que já foi paga na leitura.
    pub fn repeat_row(&mut self, row: Row, times: usize) -> Vec<Row> {
        let cost = row_cost(&row);
        self.repeat(row, cost, times)
    }

    /// `times` cópias de `cell`, como em [`Sink::repeat_row`].
    pub fn repeat_cell(&mut self, cell: Cell, times: usize) -> Vec<Cell> {
        let cost = cell_cost(&cell);
        self.repeat(cell, cost, times)
    }

    fn repeat<T: Clone>(&mut self, item: T, cost: Budget, times: usize) -> Vec<T> {
        let mut copies = Vec::new();
        for _ in 1..times {
            if !self.take(cost) {
                break;
            }
            copies.push(item.clone());
        }
        copies.push(item);
        copies
    }

    /// Acrescenta `text` a `out`, até onde o teto de texto deixa. Trecho com as mesmas
    /// marcas do anterior se junta a ele.
    pub fn push_text(&mut self, out: &mut Vec<Inline>, text: &str, marks: Marks) {
        if text.is_empty() || self.exhausted {
            return;
        }
        let fitting = first_chars(text, self.left.text);
        self.left.text -= fitting.chars().count();
        if fitting.len() < text.len() {
            self.exhausted = true;
            self.notes.truncated = true;
        }
        if fitting.is_empty() {
            return;
        }
        if let Some(Inline::Text {
            text: last,
            marks: last_marks,
        }) = out.last_mut()
            && *last_marks == marks
        {
            last.push_str(fitting);
            return;
        }
        if self.left.inlines > 0 {
            self.left.inlines -= 1;
            let text = fitting.to_owned();
            out.push(Inline::Text { text, marks });
        } else {
            self.exhausted = true;
            self.notes.truncated = true;
        }
    }

    /// Acrescenta `text`, escrito com a fonte de símbolos `font`: cada letra vira o caractere
    /// que ela desenha. A que não tem equivalente deixa a marca no lugar, em vez de uma
    /// letra que o documento não mostra; e assim também a da área de uso privado do Unicode,
    /// que só a fonte original desenha.
    pub fn push_symbols(&mut self, out: &mut Vec<Inline>, text: &str, marks: Marks, font: Option<SymbolFont>) {
        if font.is_none() && !text.contains(is_private) {
            self.push_text(out, text, marks);
            return;
        }
        let mut written = String::new();
        for c in text.chars() {
            let as_text = Some(c).filter(|c| !is_private(*c));
            let symbol = font.map_or(as_text, |font| font.symbol(c));
            if let Some(symbol) = symbol {
                written.push(symbol);
            } else {
                self.push_text(out, &written, marks);
                written.clear();
                self.omit(out, Omission::Symbol);
            }
        }
        self.push_text(out, &written, marks);
    }

    /// Acrescenta `inline`, que não é texto e desconta `chars` do teto de texto.
    pub fn push_inline(&mut self, out: &mut Vec<Inline>, inline: Inline, chars: usize) {
        let cost = Budget {
            inlines: 1,
            text: chars,
            ..Budget::default()
        };
        if self.take(cost) {
            out.push(inline);
        }
    }

    /// Acrescenta o endereço `target` do link cujo conteúdo é o que entrou em `out` depois de
    /// `start`. O link sem conteúdo não aparece, e o que já se escreve com o próprio endereço
    /// não o repete — só a igualdade vale: um texto parecido com o destino é justamente o que
    /// quem lê precisa notar.
    pub fn push_link_target(&mut self, out: &mut Vec<Inline>, start: Extent, target: &str) {
        let text = start.text_after(out);
        let target = one_line(first_chars(target, MAX_TARGET_CHARS));
        if target.is_empty() || Extent::of(out) == start || bare_address(&text) == bare_address(&target) {
            return;
        }
        let shown = first_chars(&target, MAX_SHOWN_TARGET_CHARS);
        let mut address = shown.to_owned();
        if shown.len() < target.len() {
            address.push('…');
        }
        let chars = address.chars().count();
        self.push_inline(out, Inline::LinkTarget(address), chars);
    }

    /// Conta algo que ficou de fora, sem lugar no texto.
    pub fn count(&mut self, omission: Omission) {
        let count = self.notes.omitted.entry(omission).or_default();
        *count = count.saturating_add(1);
    }

    /// Conta algo que ficou de fora e deixa a marca no lugar dele.
    pub fn omit(&mut self, out: &mut Vec<Inline>, omission: Omission) {
        self.count(omission);
        self.push_inline(out, Inline::Omitted(omission), OMISSION_CHARS);
    }

    /// O marcador que o item mostra. Depois de uma lacuna, nenhum número é mostrado.
    pub fn marker(&mut self, numbered: &Numbered) -> Option<Marker> {
        match numbered {
            Numbered::Plain => None,
            Numbered::Label(text, gap) if !self.has_gap => Some(self.label(text, *gap)),
            Numbered::Label(..) | Numbered::Unknown => Some(self.unknown_number()),
        }
    }

    /// O marcador `text`, dentro do teto de tamanho e descontado do teto de texto. Quando o
    /// texto acaba nele, o item fica sem número, e não com um pedaço.
    fn label(&mut self, text: &str, gap: MarkerGap) -> Marker {
        let fitting = first_chars(text, self.max_marker_chars);
        if fitting.len() < text.len() {
            self.notes.truncated = true;
        }
        let cost = Budget {
            text: fitting.chars().count(),
            ..Budget::default()
        };
        let text = fitting.to_owned();
        if self.take(cost) {
            Marker::Label { text, gap }
        } else {
            self.unknown_number()
        }
    }

    /// O marcador do item cujo número não se sabe.
    pub fn unknown_number(&mut self) -> Marker {
        self.count(Omission::Number);
        Marker::Unknown
    }

    /// A posição da imagem da parte `path`, lida e conferida na primeira citação.
    ///
    /// `None` é a imagem que não entra — ausente, ilegível, acima do teto ou de formato
    /// que o navegador não desenha. Quem conta o aviso é quem chama: no `.odt` a mesma
    /// moldura oferece alternativas, e só a falta de todas é uma imagem perdida.
    pub fn image(&mut self, archive: &mut Archive<'_>, path: &str) -> Option<usize> {
        let index = if let Some(&known) = self.by_path.get(path) {
            known
        } else {
            let index = self.load_image(archive, path);
            self.by_path.insert(path.to_owned(), index);
            index
        }?;
        self.left.image_uses = self.left.image_uses.checked_sub(1)?;
        Some(index)
    }

    fn load_image(&mut self, archive: &mut Archive<'_>, path: &str) -> Option<usize> {
        if self.images.len() >= self.max_images {
            return None;
        }
        let bytes = archive.read(path, self.max_image_bytes).ok().flatten()?;
        let kind = ImageType::sniff(&bytes)?;
        let index = self.images.len();
        self.images.push(Image { kind, bytes });
        Some(index)
    }

    /// A prévia pronta.
    pub fn finish(self, format: Format, parts: Parts) -> Preview {
        Preview {
            format,
            headers: parts.headers,
            blocks: parts.blocks,
            footers: parts.footers,
            footnotes: parts.footnotes,
            images: self.images,
            notes: self.notes,
        }
    }
}

/// Até onde vai o conteúdo de um parágrafo em montagem. O texto novo se junta ao último
/// trecho quando as marcas são as mesmas, e por isso só contar trechos não basta.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Extent {
    inlines: usize,
    last_text: usize,
}

impl Extent {
    pub const fn of(out: &[Inline]) -> Self {
        Self {
            inlines: out.len(),
            last_text: match out.last() {
                Some(Inline::Text { text, .. }) => text.len(),
                _ => 0,
            },
        }
    }

    /// O texto que entrou em `out` depois daqui.
    fn text_after(self, out: &[Inline]) -> String {
        let mut added = String::new();
        for (index, inline) in out.iter().enumerate().skip(self.inlines.saturating_sub(1)) {
            if let Inline::Text { text, .. } = inline {
                let from = if index < self.inlines { self.last_text } else { 0 };
                added.push_str(text.get(from..).unwrap_or_default());
            }
        }
        added
    }
}

/// `address` sem o que os editores acrescentam ao que a pessoa digitou.
fn bare_address(address: &str) -> String {
    let address = address.trim().to_lowercase();
    let scheme = ["https://", "http://", "mailto:"]
        .into_iter()
        .find_map(|scheme| address.strip_prefix(scheme));
    scheme.unwrap_or(&address).trim_end_matches('/').to_owned()
}

/// `address` sem os caracteres que quebram a linha, somem ou invertem a direção do texto: com
/// eles, o que se lê não é aonde o link leva.
fn one_line(address: &str) -> String {
    let misleads = |c: char| {
        c.is_control()
            || matches!(c, '\u{200B}'..='\u{200F}' | '\u{2028}'..='\u{202E}' | '\u{2060}'..='\u{206F}' | '\u{FEFF}')
    };
    address.trim().chars().filter(|&c| !misleads(c)).collect()
}

/// O texto que um leitor montou, separado pelo lugar que ocupa no documento.
#[derive(Default)]
pub struct Parts {
    pub headers: Vec<PageRegion>,
    pub blocks: Vec<Block>,
    pub footers: Vec<PageRegion>,
    pub footnotes: Vec<Footnote>,
}

/// Os primeiros `count` caracteres de `text`.
pub fn first_chars(text: &str, count: usize) -> &str {
    text.char_indices()
        .nth(count)
        .and_then(|(end, _)| text.get(..end))
        .unwrap_or(text)
}

fn row_cost(row: &Row) -> Budget {
    let mut cost = Budget::BLOCK;
    for cell in &row.cells {
        cost.add(cell_cost(cell));
    }
    cost
}

fn cell_cost(cell: &Cell) -> Budget {
    let mut cost = blocks_cost(&cell.blocks);
    cost.cells += 1;
    cost
}

fn blocks_cost(blocks: &[Block]) -> Budget {
    let mut cost = Budget::default();
    for block in blocks {
        cost.add(match block {
            Block::Paragraph(paragraph) => {
                let marker = match &paragraph.marker {
                    Some(Marker::Label { text, .. }) => text.chars().count(),
                    Some(Marker::Unknown) | None => 0,
                };
                let mut cost = inlines_cost(&paragraph.inlines);
                cost.blocks += 1;
                cost.text += marker;
                cost
            }
            Block::Table(table) => {
                let mut cost = Budget::BLOCK;
                for row in &table.rows {
                    cost.add(row_cost(row));
                }
                cost
            }
            Block::TextBox(blocks) => {
                let mut cost = blocks_cost(blocks);
                cost.blocks += 1;
                cost
            }
        });
    }
    cost
}

fn inlines_cost(inlines: &[Inline]) -> Budget {
    let mut cost = Budget {
        inlines: inlines.len(),
        ..Budget::default()
    };
    for inline in inlines {
        match inline {
            Inline::Text { text, .. } | Inline::LinkTarget(text) => cost.text += text.chars().count(),
            Inline::Image(_) => cost.image_uses += 1,
            Inline::Omitted(_) => cost.text += OMISSION_CHARS,
            Inline::Break | Inline::Note(_) | Inline::PageNumber | Inline::PageCount => cost.text += 1,
        }
    }
    cost
}

/// Se o último texto de `out` termina em espaço — ou se não há texto antes, o começo do
/// parágrafo, onde espaço também não conta. O ODF junta espaços como o HTML.
pub fn ends_in_space(out: &[Inline]) -> bool {
    match out.last() {
        Some(Inline::Text { text, .. }) => text.ends_with(' '),
        Some(Inline::Break) | None => true,
        Some(_) => false,
    }
}

/// Se algum bloco tem o que mostrar. Parágrafo vazio, numerado ou não, não conta.
pub fn has_content(blocks: &[Block]) -> bool {
    blocks.iter().any(|block| match block {
        Block::Paragraph(paragraph) => paragraph.inlines.iter().any(|inline| match inline {
            Inline::Text { text, .. } => !text.trim().is_empty(),
            Inline::Break => false,
            _ => true,
        }),
        Block::Table(table) => table
            .rows
            .iter()
            .any(|row| row.cells.iter().any(|cell| has_content(&cell.blocks))),
        Block::TextBox(blocks) => has_content(blocks),
    })
}
