//! Onde cada objeto do PDF está: a tabela de referências (PDF 32000-1 §7.5.4 e §7.5.8) e, se
//! ela não serve, a varredura do arquivo.

use std::collections::hash_map::Entry;
use std::collections::{HashMap, HashSet};

use lopdf::{Dictionary, Object, ObjectId};
use memchr::memmem;

use crate::pdf::{Lost, Pdf, has_type};
use crate::syntax::{Parser, is_whitespace};

/// O maior número de objeto que um PDF usa (PDF 32000-1, anexo C).
const MAX_OBJECTS: usize = 8_388_607;

/// Quantas linhas a tabela pode ter num arquivo qualquer, e quantos bytes de arquivo
/// justificam cada uma a mais. Mesmo comprimido, um objeto custa isso ao arquivo.
const BASE_OBJECTS: usize = 100_000;
const BYTES_PER_OBJECT: usize = 8;

/// O trabalho de guardar uma linha da tabela.
const ROW_WORK: usize = 16;

/// Onde se procura o `startxref`, contado do fim do arquivo.
const TAIL_BYTES: usize = 1024;

/// O maior cabeçalho de objeto antes da palavra `obj`: dois números e o espaço entre eles.
const MAX_HEADER_BYTES: usize = 32;

/// O maior trecho de `trailer` que se guarda, contando os textos dele.
const MAX_TRAILER_TEXT: usize = 4 * 1024;

/// Onde um objeto está.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Place {
    /// Em lugar nenhum: a gravação mais recente o apagou.
    Free,
    /// Nesta posição do arquivo.
    At(usize),
    /// Dentro do stream de objetos deste número.
    In(u32),
}

/// O que o `trailer` diz do documento, só na parte que se usa.
#[derive(Default)]
pub struct Trailer {
    pub root: Option<ObjectId>,
    pub encrypt: Option<Object>,
    pub id: Option<Object>,
}

impl Trailer {
    /// O `trailer` com o que `dict` diz; `other` fica com o que `dict` não diz.
    fn read(dict: &Dictionary, other: Self) -> Self {
        let small = |key: &[u8]| dict.get(key).ok().filter(|value| is_small(value)).cloned();
        Self {
            root: dict.get(b"Root").and_then(Object::as_reference).ok().or(other.root),
            encrypt: small(b"Encrypt").or(other.encrypt),
            id: small(b"ID").or(other.id),
        }
    }
}

/// Se os textos de `value` têm um tamanho que um `trailer` real teria.
fn is_small(value: &Object) -> bool {
    fn text_bytes(value: &Object) -> usize {
        match value {
            Object::String(text, _) | Object::Name(text) => text.len(),
            Object::Array(items) => items.iter().map(|item| 1 + text_bytes(item)).sum(),
            Object::Dictionary(dict) => dict.iter().map(|(key, value)| 1 + key.len() + text_bytes(value)).sum(),
            _ => 0,
        }
    }
    text_bytes(value) <= MAX_TRAILER_TEXT
}

/// Quantas linhas a tabela de `pdf` pode ter.
fn capacity(pdf: &Pdf<'_>) -> usize {
    (BASE_OBJECTS + pdf.bytes.len() / BYTES_PER_OBJECT).min(MAX_OBJECTS)
}

/// A tabela de referências, com o `trailer`.
#[derive(Default)]
pub struct Table {
    places: HashMap<u32, Place>,
    pub trailer: Trailer,
}

impl Table {
    pub fn place(&self, number: u32) -> Option<Place> {
        self.places.get(&number).copied()
    }

    pub fn is_empty(&self) -> bool {
        self.places.is_empty()
    }

    /// Anota onde está o objeto `number`; `replace` diz se o que já se sabia dele é velho.
    ///
    /// A tabela cheia encerra a leitura: o arquivo descreve mais objetos do que cabem nele.
    pub fn set(&mut self, pdf: &Pdf<'_>, number: u32, place: Place, replace: bool) -> Result<(), Lost> {
        let is_full = self.places.len() >= capacity(pdf);
        match self.places.entry(number) {
            Entry::Occupied(mut entry) => {
                if replace {
                    entry.insert(place);
                }
            }
            Entry::Vacant(_) if is_full => {
                pdf.budget.refuse();
                return Err(Lost);
            }
            Entry::Vacant(entry) => {
                entry.insert(place);
            }
        }
        Ok(())
    }

    /// Lê a tabela que o arquivo declara, com as das gravações anteriores.
    pub fn declared(pdf: &Pdf<'_>) -> Result<Self, Lost> {
        let start = declared_start(pdf.bytes).ok_or(Lost)?;
        // Quando há lixo antes do cabeçalho, uns contam as posições a partir dele e outros a
        // partir do começo do arquivo; vale a conta que leva a uma tabela.
        let header = memmem::find(pdf.bytes.get(..TAIL_BYTES).unwrap_or(pdf.bytes), b"%PDF-");
        let origins = [header.unwrap_or(0), 0];
        let mut last = Err(Lost);
        for origin in origins {
            last = Sections::read(pdf, origin, start);
            if last.is_ok() || header.unwrap_or(0) == 0 {
                break;
            }
        }
        last
    }
}

/// A posição que o último `startxref` dá, se é a da última gravação.
fn declared_start(bytes: &[u8]) -> Option<usize> {
    let end = bytes.iter().rposition(|&byte| !is_whitespace(byte))? + 1;
    let tail_start = end.saturating_sub(TAIL_BYTES);
    let tail = bytes.get(tail_start..end)?;
    let keyword = memmem::rfind(tail, b"startxref")?;
    let mut parser = Parser::new(tail, keyword);
    if !parser.keyword(b"startxref") {
        return None;
    }
    let start = usize::try_from(parser.number().ok()?).ok()?;
    // Objeto depois do ponteiro é de uma gravação que perdeu o fim, e a tabela é da anterior.
    let after = tail.get(parser.position()..)?;
    memmem::find(after, b"obj").is_none().then_some(start)
}

/// A leitura das seções da tabela, da gravação mais recente para a mais antiga: o que uma
/// seção diz de um objeto prevalece sobre o que dizem as anteriores a ela.
struct Sections<'p, 'a> {
    pdf: &'p Pdf<'a>,
    /// De onde as posições se contam.
    origin: usize,
    table: Table,
    /// Os objetos que a seção em leitura dá por livres. Num PDF híbrido é assim que ela esconde
    /// dos leitores antigos o que está na forma comprimida, e por isso só se anotam depois dela.
    freed: Vec<u32>,
}

impl<'p, 'a> Sections<'p, 'a> {
    fn read(pdf: &'p Pdf<'a>, origin: usize, start: usize) -> Result<Table, Lost> {
        let mut sections = Self {
            pdf,
            origin,
            table: Table::default(),
            freed: Vec::new(),
        };
        let mut next = sections.section(start)?;
        let mut visited = HashSet::from([start]);
        // A seção antiga que não se lê só esconde objetos, e a falta deles aparece ao serem
        // pedidos.
        while let Some(at) = next.filter(|&at| visited.insert(at)) {
            next = sections.section(at).ok().flatten();
        }
        Ok(sections.table)
    }

    /// Lê a seção em `at` e devolve onde está a anterior.
    fn section(&mut self, at: usize) -> Result<Option<usize>, Lost> {
        let at = self.origin.checked_add(at).ok_or(Lost)?;
        let is_classic = self
            .pdf
            .parse(self.pdf.bytes, at, |parser| Ok(parser.keyword(b"xref")))?;
        let dict = if is_classic {
            self.classic(at)?
        } else {
            self.compressed(at)?
        };
        let previous = std::mem::take(&mut self.table.trailer);
        // O que já se sabia é da gravação mais recente, e completa-se com o desta.
        let older = Trailer::read(&dict, Trailer::default());
        self.table.trailer = Trailer {
            root: previous.root.or(older.root),
            encrypt: previous.encrypt.or(older.encrypt),
            id: previous.id.or(older.id),
        };
        let position = |key: &[u8]| {
            let value = dict.get(key).and_then(Object::as_i64).ok()?;
            usize::try_from(value).ok()
        };
        if is_classic && let Some(hybrid) = position(b"XRefStm") {
            // O PDF híbrido repete na forma comprimida o que o leitor antigo não vê.
            let at = self.origin.checked_add(hybrid).ok_or(Lost)?;
            self.compressed(at)?;
        }
        for number in std::mem::take(&mut self.freed) {
            self.set(number.into(), Place::Free)?;
        }
        Ok(position(b"Prev"))
    }

    /// A tabela em texto: subseções de linhas `posição geração n|f`, e o `trailer`.
    fn classic(&mut self, at: usize) -> Result<Dictionary, Lost> {
        let mut parser = Parser::new(self.pdf.bytes, at);
        parser.keyword(b"xref");
        while !parser.keyword(b"trailer") {
            let first = parser.number()?;
            let count = parser.number()?;
            for index in 0..count {
                // A contagem errada para mais acaba no `trailer`.
                let Ok(offset) = parser.number() else { break };
                parser.number()?;
                let is_used = parser.keyword(b"n");
                if !is_used && !parser.keyword(b"f") {
                    return Err(Lost);
                }
                let offset = usize::try_from(offset).ok().filter(|&offset| is_used && offset > 0);
                let number = first.saturating_add(index);
                match offset.and_then(|offset| offset.checked_add(self.origin)) {
                    Some(offset) => self.set(number, Place::At(offset))?,
                    None => self.free(number)?,
                }
            }
        }
        self.pdf.budget.spend(parser.work())?;
        let at = parser.position();
        self.pdf.parse(self.pdf.bytes, at, Parser::dictionary)
    }

    /// A tabela num stream: linhas de três campos, com as larguras em `/W`.
    fn compressed(&mut self, at: usize) -> Result<Dictionary, Lost> {
        let (dict, rows) = self.pdf.table_stream(at)?;
        let numbers = |key: &[u8]| -> Option<Vec<usize>> {
            let items = dict.get(key).ok()?.as_array().ok()?;
            items
                .iter()
                .map(|item| usize::try_from(item.as_i64().ok()?).ok())
                .collect()
        };
        let Some([kind_width, second_width, third_width]) =
            numbers(b"W").as_deref().and_then(|w| w.first_chunk().copied())
        else {
            return Err(Lost);
        };
        let widths = [kind_width, second_width, third_width];
        let row_bytes: usize = widths.iter().map(|&width| width.min(size_of::<u64>() + 1)).sum();
        if row_bytes == 0 || widths.iter().any(|&width| width > size_of::<u64>()) {
            return Err(Lost);
        }
        self.pdf.budget.spend(rows.len() / row_bytes * ROW_WORK)?;
        let size = self.pdf.size(&dict, b"Size").unwrap_or(usize::MAX);
        let sections = numbers(b"Index").unwrap_or_else(|| vec![0, size]);
        let mut rows = rows.chunks_exact(row_bytes);
        for section in sections.as_chunks::<2>().0 {
            let &[first, count] = section;
            for (index, row) in rows.by_ref().take(count).enumerate() {
                let (kind, rest) = row.split_at_checked(kind_width).unwrap_or_default();
                let (second, _) = rest.split_at_checked(second_width).unwrap_or_default();
                let kind = if kind_width == 0 { 1 } else { big_endian(kind) };
                let place = self.place(kind, big_endian(second));
                let number = u64::try_from(first.saturating_add(index)).unwrap_or(u64::MAX);
                self.set(number, place)?;
            }
        }
        Ok(dict)
    }

    fn place(&self, kind: u64, value: u64) -> Place {
        let place = match kind {
            1 => usize::try_from(value)
                .ok()
                .and_then(|offset| offset.checked_add(self.origin))
                .map(Place::At),
            2 => u32::try_from(value).ok().map(Place::In),
            _ => None,
        };
        place.unwrap_or(Place::Free)
    }

    fn free(&mut self, number: u64) -> Result<(), Lost> {
        if self.freed.len() >= capacity(self.pdf) {
            self.pdf.budget.refuse();
            return Err(Lost);
        }
        self.freed.extend(u32::try_from(number));
        Ok(())
    }

    fn set(&mut self, number: u64, place: Place) -> Result<(), Lost> {
        // O número que não cabe não é de objeto nenhum que se possa citar.
        u32::try_from(number).map_or(Ok(()), |number| self.table.set(self.pdf, number, place, false))
    }
}

fn big_endian(field: &[u8]) -> u64 {
    field.iter().fold(0, |value, &byte| (value << 8) | u64::from(byte))
}

// ── Varredura ───────────────────────────────────────────────────────────────

/// O que a varredura do arquivo achou, na ordem em que está nele.
#[derive(Default)]
pub struct Scan {
    pub table: Table,
    /// Os streams de objetos e onde cada um está.
    pub containers: Vec<(u32, usize)>,
    /// O último objeto que se diz o catálogo.
    pub catalog: Option<ObjectId>,
    /// Os tamanhos que os streams citam por referência, procurados quando um deles o faz.
    lengths: Option<HashMap<u32, (usize, usize)>>,
}

/// Procura os objetos pelo cabeçalho deles (`7 0 obj`), sem olhar a tabela. O mesmo número
/// mais adiante é uma gravação mais recente, e prevalece. O objeto que não se lê e o arquivo que
/// acaba antes da hora são perdas ([`Pdf::note_loss`]).
pub fn scan(pdf: &Pdf<'_>) -> Result<Scan, Lost> {
    let mut scan = Scan::default();
    let mut at = 0;
    let mut last = 0;
    pdf.budget.spend(pdf.bytes.len())?;
    while !pdf.budget.is_exhausted() {
        let rest = pdf.bytes.get(at..).unwrap_or_default();
        let found = memmem::find(rest, b"obj");
        let before = rest.get(..found.unwrap_or(rest.len())).unwrap_or_default();
        for keyword in memmem::find_iter(before, b"trailer") {
            let dict = pdf.parse(pdf.bytes, at + keyword, |parser| {
                parser.keyword(b"trailer");
                parser.dictionary()
            });
            if let Ok(dict) = dict {
                let older = std::mem::take(&mut scan.table.trailer);
                scan.table.trailer = Trailer::read(&dict, older);
            }
        }
        let Some(found) = found.map(|found| at + found) else {
            break;
        };
        at = match header_start(pdf.bytes, found) {
            Some(start) => {
                last = start;
                scan.object(pdf, start)?.unwrap_or(found + 3)
            }
            None => found + 3,
        };
    }
    if !has_end(pdf.bytes.get(last..).unwrap_or_default()) {
        pdf.note_loss();
    }
    Ok(scan)
}

/// Se depois do último objeto, em `rest`, vem o ponteiro para a tabela, que encerra toda
/// gravação. Sem ele o arquivo foi cortado, e não se sabe o que vinha depois.
fn has_end(rest: &[u8]) -> bool {
    memmem::rfind(rest, b"startxref").is_some_and(|at| {
        let mut parser = Parser::new(rest, at);
        parser.keyword(b"startxref") && parser.number().is_ok()
    })
}

/// Os objetos que são só um número, como o `/Length` que se cita por referência. O mesmo objeto
/// pode ter mais de um, e o de um PDF guardado dentro deste também está aqui: ficam o primeiro e o
/// último, e quem os usa confere.
fn integers(pdf: &Pdf<'_>) -> Result<HashMap<u32, (usize, usize)>, Lost> {
    let mut integers: HashMap<u32, (usize, usize)> = HashMap::new();
    pdf.budget.spend(pdf.bytes.len())?;
    for keyword in memmem::find_iter(pdf.bytes, b"obj") {
        let Some(start) = header_start(pdf.bytes, keyword) else {
            continue;
        };
        let found = pdf.parse(pdf.bytes, start, |parser| Ok((parser.header()?, parser.number()?)));
        let Ok(((number, _), Ok(value))) = found.map(|(id, value)| (id, usize::try_from(value))) else {
            continue;
        };
        if integers.len() >= capacity(pdf) {
            break;
        }
        integers.entry(number).or_insert((value, value)).1 = value;
    }
    Ok(integers)
}

impl Scan {
    /// Onde acaba o stream que cita o tamanho por referência, se um dos objetos citados leva a
    /// um fim. A tabela ainda não existe, e parar no primeiro `endstream` entraria no PDF que o
    /// stream guarda.
    fn end_by_reference(&mut self, pdf: &Pdf<'_>, dict: &Dictionary, content: usize) -> Result<Option<usize>, Lost> {
        let Ok((number, _)) = dict.get(b"Length").and_then(Object::as_reference) else {
            return Ok(None);
        };
        let lengths = match &mut self.lengths {
            Some(lengths) => lengths,
            unknown => unknown.insert(integers(pdf)?),
        };
        let Some(&(first, last)) = lengths.get(&number) else {
            return Ok(None);
        };
        Ok([last, first]
            .into_iter()
            .filter_map(|length| content.checked_add(length))
            .find(|&end| pdf.is_end_of_stream(end)))
    }

    /// Anota o objeto cujo cabeçalho está em `start`. Sendo um stream, devolve onde ele
    /// acaba: o conteúdo pode ser outro PDF, e os objetos de lá não são deste.
    fn object(&mut self, pdf: &Pdf<'_>, start: usize) -> Result<Option<usize>, Lost> {
        let Ok(found) = pdf.object_at(start) else {
            pdf.note_loss();
            return Ok(None);
        };
        let (number, _) = found.id;
        self.table.set(pdf, number, Place::At(start), true)?;
        if has_type(&found.object, b"Catalog") {
            self.catalog = Some(found.id);
        }
        let (Some(content), Ok(dict)) = (found.stream_start, found.object.as_dict()) else {
            return Ok(None);
        };
        if dict.has_type(b"ObjStm") {
            self.containers.push((number, start));
        }
        if dict.has_type(b"XRef") {
            let older = std::mem::take(&mut self.table.trailer);
            self.table.trailer = Trailer::read(dict, older);
        }
        if let Some(end) = self.end_by_reference(pdf, dict, content)? {
            return Ok(Some(end));
        }
        // O stream que não acaba levaria consigo todos os objetos que vêm depois dele, e o que
        // só acaba no fim de outro, os que estão entre os dois.
        let end = pdf.content(found.id, dict, content).range.end;
        let is_cut = end >= pdf.bytes.len();
        let declared = pdf
            .size(dict, b"Length")
            .and_then(|length| content.checked_add(length))
            .filter(|&declared| declared < end);
        Ok(declared.or_else(|| (!is_cut).then_some(end)))
    }
}

/// Onde começa o cabeçalho que termina com a palavra `obj` em `keyword`, se é um.
fn header_start(bytes: &[u8], keyword: usize) -> Option<usize> {
    let window_start = keyword.saturating_sub(MAX_HEADER_BYTES);
    let before = bytes.get(window_start..keyword)?;
    let without_space = |text: &[u8]| {
        text.iter()
            .rposition(|&byte| !is_whitespace(byte))
            .map_or(0, |last| last + 1)
    };
    let without_digits = |text: &[u8]| {
        text.iter()
            .rposition(|byte| !byte.is_ascii_digit())
            .map_or(0, |last| last + 1)
    };
    let generation = before.get(..without_space(before))?;
    let gap = generation.get(..without_digits(generation))?;
    let number = gap.get(..without_space(gap))?;
    let start = without_digits(number);
    let is_header = gap.len() < generation.len() && number.len() < gap.len() && start < number.len();
    is_header.then_some(window_start + start)
}

#[cfg(test)]
mod tests {
    use super::{Place, Table, declared_start, header_start, scan};
    use crate::budget::Budget;
    use crate::pdf::Pdf;

    fn table(bytes: &[u8]) -> Option<Table> {
        Table::declared(&Pdf::new(bytes, &Budget::for_file(bytes.len()))).ok()
    }

    /// Um arquivo que é só a tabela, com a posição dela no fim.
    fn with_table(table: &str) -> Vec<u8> {
        format!("%PDF-1.7\n{table}\nstartxref\n9\n%%EOF\n").into_bytes()
    }

    #[test]
    fn the_last_pointer_is_the_one_that_counts() {
        assert_eq!(
            declared_start(b"startxref 7 %%EOF startxref\r\n 42\r\n%%EOF\0\0"),
            Some(42)
        );
        assert_eq!(
            declared_start(b"startxref 42 %%EOF 7 0 obj <<>> endobj"),
            None,
            "a gravação que veio depois perdeu o fim"
        );
        assert_eq!(declared_start(b"startxref"), None);
        assert_eq!(declared_start(b"%PDF-1.7"), None);
    }

    #[test]
    fn rows_are_read_even_when_the_count_is_wrong() {
        let bytes = with_table(
            "xref\n0 9\n0000000000 65535 f \n0000000100 00000 n\n0000000200 00000 n \ntrailer <</Root 1 0 R>>",
        );
        let table = table(&bytes).unwrap_or_default();
        assert_eq!(table.place(0), Some(Place::Free));
        assert_eq!(table.place(1), Some(Place::At(100)));
        assert_eq!(table.place(2), Some(Place::At(200)));
        assert_eq!(table.place(3), None);
        assert_eq!(table.trailer.root, Some((1, 0)));
    }

    #[test]
    fn the_newest_section_prevails_and_a_loop_ends() {
        let old = "xref\n1 2\n0000000100 00000 n\n0000000200 00000 n\ntrailer <</Root 1 0 R/Prev 9>>\n";
        let new = format!("xref\n2 1\n0000000000 00001 f\ntrailer <</Prev {}>>", 9);
        let bytes = format!("%PDF-1.7\n{old}{new}\nstartxref\n{}\n%%EOF", 9 + old.len()).into_bytes();
        let table = table(&bytes).unwrap_or_default();
        assert_eq!(table.place(1), Some(Place::At(100)));
        assert_eq!(table.place(2), Some(Place::Free), "apagado na última gravação");
        assert_eq!(table.trailer.root, Some((1, 0)));
    }

    #[test]
    fn a_hybrid_section_hides_only_from_old_readers() {
        let hidden =
            "7 0 obj <</Type/XRef/W[1 1 1]/Index[2 1]/Size 9/Length 3>> stream\n\u{2}\u{5}\0\nendstream endobj\n";
        let text = "xref\n2 2\n0000000000 65535 f \n0000000000 65535 f \ntrailer <</Root 1 0 R/XRefStm 9>>";
        let bytes = format!("%PDF-1.7\n{hidden}{text}\nstartxref\n{}\n%%EOF", 9 + hidden.len()).into_bytes();
        let table = table(&bytes).unwrap_or_default();
        assert_eq!(table.place(2), Some(Place::In(5)));
        assert_eq!(table.place(3), Some(Place::Free));
    }

    #[test]
    fn compressed_rows_follow_their_widths_and_ranges() {
        let head = "%PDF-1.7\n7 0 obj <</Type/XRef/W[1 2 1]/Index[3 1 8 9]/Size 20/Length 12>> stream\n";
        let rows = [1, 1, 0, 0, 2, 0, 5, 1, 0, 0, 0, 0];
        let bytes = [head.as_bytes(), &rows, b"\nendstream endobj startxref 9 %%EOF"].concat();
        let table = table(&bytes).unwrap_or_default();
        assert_eq!(table.place(3), Some(Place::At(256)));
        assert_eq!(table.place(8), Some(Place::In(5)));
        assert_eq!(table.place(9), Some(Place::Free));
        assert_eq!(table.place(10), None);
    }

    #[test]
    fn a_header_is_two_numbers_before_the_word() {
        let start = |text: &str| header_start(text.as_bytes(), text.len());
        assert_eq!(start("x 12 0 "), Some(2));
        assert_eq!(start("endobj7\n0\t"), Some(6));
        assert_eq!(start("end"), None);
        assert_eq!(start(" 12 "), None);
        assert_eq!(start("a12"), None);
    }

    #[test]
    fn the_scan_skips_what_is_inside_a_stream() {
        let bytes = b"1 0 obj <</Length 30>> stream\n9 0 obj <</Type/Catalog>> endobj\nendstream endobj\n\
            2 0 obj 5 endobj 2 0 obj <</Type/Catalog>> endobj trailer <</Root 2 0 R>>";
        let budget = Budget::for_file(bytes.len());
        let found = scan(&Pdf::new(bytes, &budget)).unwrap_or_default();
        assert_eq!(found.table.place(9), None);
        assert_eq!(found.table.place(1), Some(Place::At(0)));
        let last = memchr::memmem::rfind(bytes, b"2 0 obj");
        assert_eq!(
            found.table.place(2),
            last.map(Place::At),
            "vale a gravação mais recente"
        );
        assert_eq!(found.catalog, Some((2, 0)));
        assert_eq!(found.table.trailer.root, Some((2, 0)));
    }

    #[test]
    fn a_stream_without_an_end_does_not_hide_the_rest() {
        let bytes = b"1 0 obj <<>> stream\nabc endobj 2 0 obj <</Type/Catalog>> endobj";
        let budget = Budget::for_file(bytes.len());
        let found = scan(&Pdf::new(bytes, &budget)).unwrap_or_default();
        assert_eq!(found.catalog, Some((2, 0)));
    }
}
