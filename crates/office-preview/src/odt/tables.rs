//! As tabelas: linhas, células, mesclas e repetições.

use roxmltree::Node;

use super::reader::{Place, Reader};
use crate::sink::has_content;
use crate::xml::{attr, elements};
use crate::{Block, Cell, Marker, Row, Table};

/// O teto de repetição de linha e coluna (`number-rows-repeated`) e de mescla. Uma tabela
/// de texto quase nunca repete mais que algumas linhas vazias; o valor alto é o vetor.
const MAX_REPEAT: u32 = 64;

impl<'d, 'i> Reader<'_, '_, 'd, 'i> {
    pub fn table(&mut self, node: Node<'d, 'i>, at: Place, out: &mut Vec<Block>) {
        if !self.sink.take_block() {
            return;
        }
        let mut rows = Vec::new();
        self.rows_into(node, at.deeper(), &mut rows);
        out.push(Block::Table(Table { rows }));
    }

    fn rows_into(&mut self, container: Node<'d, 'i>, at: Place, rows: &mut Vec<Row>) {
        if !self.sink.descend(at.depth) {
            return;
        }
        for node in elements(container) {
            match node.tag_name().name() {
                "table-row" => {
                    if !self.sink.take_block() {
                        return;
                    }
                    let row = self.row(node, at.deeper());
                    let is_filled = row.cells.iter().any(|cell| has_content(&cell.blocks));
                    let times = self.repeat(node, "number-rows-repeated", is_filled);
                    let mut copies = self.sink.repeat_row(row, times);
                    for row in copies.iter_mut().skip(1) {
                        self.forget_numbers(row.cells.iter_mut());
                    }
                    rows.append(&mut copies);
                }
                "table-header-rows" | "table-rows" | "table-row-group" => {
                    self.rows_into(node, at.deeper(), rows);
                }
                _ => {}
            }
        }
    }

    fn row(&mut self, row: Node<'d, 'i>, at: Place) -> Row {
        let mut cells = Vec::new();
        for node in elements(row) {
            match node.tag_name().name() {
                "table-cell" => {
                    if !self.sink.take_cell() {
                        break;
                    }
                    let cell = Cell {
                        col_span: span(node, "number-columns-spanned"),
                        row_span: span(node, "number-rows-spanned"),
                        blocks: self.blocks(node, at.deeper()),
                    };
                    let times = self.repeat(node, "number-columns-repeated", has_content(&cell.blocks));
                    let mut copies = self.sink.repeat_cell(cell, times);
                    self.forget_numbers(copies.iter_mut().skip(1));
                    cells.append(&mut copies);
                }
                // A célula mesclada já ocupa o lugar desta, que o editor não mostra.
                "covered-table-cell" => {
                    let blocks = self.blocks(node, at.deeper().hidden());
                    self.count_hidden(&blocks);
                }
                _ => {}
            }
        }
        Row { cells }
    }

    /// Quantas vezes o elemento se repete. O corte de repetição vazia não faz falta a
    /// ninguém; o de uma com conteúdo é avisado.
    fn repeat(&mut self, node: Node<'_, '_>, name: &str, is_filled: bool) -> usize {
        let times = span(node, name);
        if is_filled && attr(node, name).is_some_and(|value| value.trim() != times.to_string()) {
            self.sink.notes.truncated = true;
        }
        usize::try_from(times).unwrap_or(1)
    }

    /// Tira os números das cópias de uma célula repetida: cada uma teria o seu.
    fn forget_numbers<'c>(&mut self, cells: impl Iterator<Item = &'c mut Cell>) {
        for cell in cells {
            for block in &mut cell.blocks {
                if let Block::Paragraph(paragraph) = block
                    && matches!(&paragraph.marker, Some(Marker::Label { text, .. }) if text.contains(char::is_alphanumeric))
                {
                    paragraph.marker = Some(self.sink.unknown_number());
                }
            }
        }
    }
}

fn span(node: Node<'_, '_>, name: &str) -> u32 {
    attr(node, name)
        .and_then(|value| value.trim().parse::<u32>().ok())
        .unwrap_or(1)
        .clamp(1, MAX_REPEAT)
}
