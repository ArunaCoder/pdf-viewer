//! As tabelas: linhas e células, também as que estão dentro de controle de conteúdo ou de
//! revisão, e a mescla vertical.

use std::collections::HashMap;

use roxmltree::Node;

use super::reader::{Place, Reader};
use super::toggle_on;
use crate::sink::has_content;
use crate::xml::{attr, child, elements, number_attr};
use crate::{Block, Cell, Omission, Row, Table};

/// O maior `w:gridSpan` aceito numa célula.
const MAX_SPAN: u32 = 64;

/// Como uma célula participa de uma mescla vertical (`w:vMerge`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Merge {
    None,
    Start,
    Continue,
}

/// Uma célula lida, com a coluna da grade onde começa e a mescla vertical.
struct GridCell {
    column: u32,
    merge: Merge,
    cell: Cell,
}

/// Uma linha em montagem.
#[derive(Default)]
struct GridRow {
    cells: Vec<GridCell>,
    /// A coluna da grade onde a próxima célula começa.
    column: u32,
}

impl GridRow {
    fn push(&mut self, span: u32, merge: Merge, blocks: Vec<Block>) {
        self.cells.push(GridCell {
            column: self.column,
            merge,
            cell: Cell {
                col_span: span,
                row_span: 1,
                blocks,
            },
        });
        self.column = self.column.saturating_add(span);
    }
}

impl Reader<'_, '_> {
    pub fn table(&mut self, node: Node<'_, '_>, at: Place) -> Option<Table> {
        if !self.sink.take_block() {
            return None;
        }
        let mut grid = Vec::new();
        self.rows(node, at.deeper(), &mut grid);
        Some(Table { rows: merge_rows(grid) })
    }

    fn rows(&mut self, parent: Node<'_, '_>, at: Place, grid: &mut Vec<GridRow>) {
        if !self.sink.descend(at.depth) {
            return;
        }
        for node in elements(parent) {
            match node.tag_name().name() {
                "tr" => {
                    if !self.sink.take_block() {
                        return;
                    }
                    if let Some(row) = self.row(node, at) {
                        grid.push(row);
                    }
                }
                "tblPr" | "tblGrid" => {}
                _ => {
                    if let Some((inner, at)) = self.unwrap(node, at) {
                        self.rows(inner, at, grid);
                    }
                }
            }
        }
    }

    /// Uma linha; `None` para a oculta.
    fn row(&mut self, row: Node<'_, '_>, at: Place) -> Option<GridRow> {
        let properties = child(row, "trPr");
        let has = |name: &str| properties.is_some_and(|node| child(node, name).is_some_and(toggle_on));
        let at = self.revised(at.deeper(), has("ins"), has("del"));
        let is_hidden = has("hidden");
        let mut cells = GridRow::default();
        // A linha recuada começa numa coluna adiante; o vão mantém as outras no lugar.
        let before = properties
            .and_then(|node| child(node, "gridBefore"))
            .and_then(|node| number_attr(node, "val"))
            .unwrap_or(0)
            .min(MAX_SPAN);
        if before > 0 && self.sink.take_cell() {
            cells.push(before, Merge::None, Vec::new());
        }
        self.cells(row, if is_hidden { at.covered() } else { at }, &mut cells);
        if is_hidden {
            if cells.cells.iter().any(|cell| has_content(&cell.cell.blocks)) {
                self.sink.count(Omission::HiddenText);
            }
            return None;
        }
        Some(cells)
    }

    const fn revised(&mut self, at: Place, is_inserted: bool, is_deleted: bool) -> Place {
        if is_inserted || is_deleted {
            self.sink.notes.tracked_changes = true;
        }
        match (is_deleted, is_inserted) {
            (true, _) => at.deleted(),
            (false, true) => at.inserted(),
            (false, false) => at,
        }
    }

    fn cells(&mut self, parent: Node<'_, '_>, at: Place, row: &mut GridRow) {
        if !self.sink.descend(at.depth) {
            return;
        }
        for node in elements(parent) {
            match node.tag_name().name() {
                "tc" => {
                    if !self.sink.take_cell() {
                        return;
                    }
                    self.cell(node, at, row);
                }
                "trPr" | "tblPrEx" => {}
                _ => {
                    if let Some((inner, at)) = self.unwrap(node, at) {
                        self.cells(inner, at, row);
                    }
                }
            }
        }
    }

    fn cell(&mut self, node: Node<'_, '_>, at: Place, row: &mut GridRow) {
        let properties = child(node, "tcPr");
        let property = |name: &str| properties.and_then(|node| child(node, name));
        let at = self.revised(
            at.deeper(),
            property("cellIns").is_some(),
            property("cellDel").is_some(),
        );
        let span = property("gridSpan")
            .and_then(|span| number_attr(span, "val"))
            .unwrap_or(1)
            .clamp(1, MAX_SPAN);
        let merge = property("vMerge").map_or(Merge::None, |merge| match attr(merge, "val") {
            Some("restart") => Merge::Start,
            _ => Merge::Continue,
        });
        // O Word não mostra o que houver nas células que continuam uma mescla.
        let is_covered = merge == Merge::Continue;
        let blocks = self.blocks(node, if is_covered { at.covered() } else { at });
        if is_covered && has_content(&blocks) {
            self.sink.count(Omission::HiddenText);
        }
        row.push(span, merge, blocks);
    }
}

/// As linhas da tabela, com a mescla vertical resolvida: a célula que começa a mescla ocupa
/// as linhas que a continuam, e as continuações somem.
///
/// A leitura é de baixo para cima: cada linha só precisa saber, por coluna, quantas
/// continuações seguidas há logo abaixo dela.
fn merge_rows(grid: Vec<GridRow>) -> Vec<Row> {
    let mut below: HashMap<u32, u32> = HashMap::new();
    let mut rows: Vec<Row> = Vec::new();
    for row in grid.into_iter().rev() {
        let mut here = HashMap::new();
        let mut cells = Vec::new();
        for mut slot in row.cells {
            let continued = below.get(&slot.column).copied().unwrap_or(0);
            match slot.merge {
                Merge::Continue => {
                    here.insert(slot.column, continued.saturating_add(1));
                    continue;
                }
                Merge::Start => slot.cell.row_span = continued.saturating_add(1),
                Merge::None => {}
            }
            cells.push(slot.cell);
        }
        below = here;
        rows.push(Row { cells });
    }
    rows.reverse();
    rows
}
