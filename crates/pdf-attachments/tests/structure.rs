//! O índice contra arquivos de estrutura danificada, cortada ou só incomum, escritos byte a
//! byte.
//!
//! "Nenhum anexo" é uma afirmação. O que se perdeu do arquivo tem de aparecer: ou o anexo se
//! acha por outro caminho, ou a lista se diz incompleta.

use std::error::Error;
use std::fmt::Write as _;
use std::io::Write as _;

use flate2::Compression;
use flate2::write::ZlibEncoder;
use pdf_attachments::{AttachmentIndex, ExtractLimits, Integrity};

type TestResult = Result<(), Box<dyn Error>>;

/// O que o catálogo dos testes cita: a especificação 10, com o conteúdo em 11.
const ASSOCIATED: &str = "/AF[10 0 R]";
const CLIP: &str = "/Annots[<</Type/Annot/Subtype/FileAttachment/FS 10 0 R>>]";

/// Um PDF em gravações sucessivas.
struct Written {
    bytes: Vec<u8>,
    /// Os objetos da gravação em curso.
    places: Vec<(u32, usize)>,
    previous: Option<usize>,
}

impl Written {
    fn new() -> Self {
        Self {
            bytes: b"%PDF-1.7\n".to_vec(),
            places: Vec::new(),
            previous: None,
        }
    }

    fn object(&mut self, number: u32, content: impl AsRef<[u8]>) {
        self.places.push((number, self.bytes.len()));
        self.bytes.extend_from_slice(format!("{number} 0 obj\n").as_bytes());
        self.bytes.extend_from_slice(content.as_ref());
        self.bytes.extend_from_slice(b"\nendobj\n");
    }

    /// Um documento com a árvore de páginas `kids`.
    fn tree(catalog: &str, kids: &str, count: usize) -> Self {
        let mut pdf = Self::new();
        pdf.object(1, format!("<</Type/Catalog/Pages 2 0 R{catalog}>>"));
        pdf.object(2, format!("<</Type/Pages/Kids[{kids}]/Count {count}>>"));
        pdf
    }

    /// Um documento de uma página, com `catalog` e `page` acrescentados a eles.
    fn document(catalog: &str, page: &str) -> Self {
        let mut pdf = Self::tree(catalog, "3 0 R", 1);
        pdf.object(3, format!("<</Type/Page/Parent 2 0 R{page}>>"));
        pdf
    }

    /// Um anexo: a especificação em `number` e o conteúdo no número seguinte.
    fn attachment(&mut self, number: u32, name: &str) {
        self.object(number, filespec(number, name));
        self.object(number + 1, "<</Type/EmbeddedFile/Length 2>>stream\noi\nendstream");
    }

    /// Fecha a gravação com a tabela em texto, com `rows` e `trailer` acrescentados.
    fn close(&mut self, rows: &str, trailer: &str) -> Result<(), std::fmt::Error> {
        let start = self.bytes.len();
        let mut table = format!("xref\n{rows}");
        for (number, offset) in self.places.drain(..) {
            write!(table, "{number} 1\n{offset:010} 00000 n \n")?;
        }
        write!(table, "trailer\n<</Root 1 0 R/Size 99{trailer}")?;
        if let Some(previous) = self.previous.replace(start) {
            write!(table, "/Prev {previous}")?;
        }
        write!(table, ">>\nstartxref\n{start}\n%%EOF\n")?;
        self.bytes.extend_from_slice(table.as_bytes());
        Ok(())
    }

    /// Fecha a gravação na forma híbrida, com o objeto `member` no stream de objetos 20.
    fn close_with_hidden(&mut self, member: u32, rows: &str) -> TestResult {
        let table = self.bytes.len();
        let dict = format!("/Type/XRef/W[1 1 1]/Index[{member} 1]/Size 99");
        self.bytes.extend_from_slice(b"21 0 obj\n");
        self.bytes.extend_from_slice(&deflated(&dict, &[2, 20, 0])?);
        self.bytes.extend_from_slice(b"\nendobj\n");
        self.close(rows, &format!("/XRefStm {table}"))?;
        Ok(())
    }

    fn closed(mut self) -> Result<Vec<u8>, std::fmt::Error> {
        self.close("", "")?;
        Ok(self.bytes)
    }
}

fn filespec(number: u32, name: &str) -> String {
    format!("<</Type/Filespec/F({name})/EF<</F {} 0 R>>>>", number + 1)
}

fn deflated(dict: &str, content: &[u8]) -> Result<Vec<u8>, std::io::Error> {
    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
    encoder.write_all(content)?;
    let packed = encoder.finish()?;
    let head = format!("<<{dict}/Filter/FlateDecode/Length {}>>stream\n", packed.len());
    Ok([head.as_bytes(), &packed, b"\nendstream"].concat())
}

fn replaced(bytes: &[u8], from: &str, to: &str) -> Result<Vec<u8>, String> {
    let at = memchr::memmem::find(bytes, from.as_bytes()).ok_or_else(|| format!("{from} não está no arquivo"))?;
    let mut bytes = bytes.to_vec();
    bytes.splice(at..at + from.len(), to.bytes());
    Ok(bytes)
}

/// Os nomes listados e se a lista se diz incompleta.
fn listing(bytes: &[u8]) -> Result<(Vec<String>, bool), Box<dyn Error>> {
    let index = AttachmentIndex::open(bytes, None)?;
    let names = index.attachments().map(|attachment| attachment.name.clone()).collect();
    Ok((names, index.is_incomplete()))
}

fn listed(names: &[&str]) -> (Vec<String>, bool) {
    (names.iter().map(|&name| name.to_owned()).collect(), false)
}

fn incomplete(names: &[&str]) -> (Vec<String>, bool) {
    (listed(names).0, true)
}

#[test]
fn a_page_that_cannot_be_read_makes_the_list_incomplete() -> TestResult {
    let mut pdf = Written::tree("", "3 0 R 4 0 R", 2);
    pdf.object(3, format!("<</Type/Page/Parent 2 0 R{CLIP}>>"));
    pdf.attachment(10, "a.txt");
    assert_eq!(listing(&pdf.closed()?)?, incomplete(&["a.txt"]));
    Ok(())
}

/// É página o que não tem filhos, e nó da árvore o que os tem, digam eles o que disserem.
#[test]
fn pages_and_nodes_without_a_type_are_read() -> TestResult {
    let page = format!("<</Parent 2 0 R{CLIP}>>");
    let mistyped = format!("<</Type/page/Parent 2 0 R{CLIP}>>");
    let cases = [
        ("página sem tipo", vec![(4, page.as_str())]),
        ("página com o tipo errado", vec![(4, &mistyped)]),
        (
            "nó sem tipo",
            vec![(4, "<</Parent 2 0 R/Count 1/Kids[5 0 R]>>"), (5, &page)],
        ),
    ];
    for (case, objects) in cases {
        let mut pdf = Written::tree("", "4 0 R", 1);
        for (number, content) in objects {
            pdf.object(number, content);
        }
        pdf.attachment(10, "a.txt");
        assert_eq!(listing(&pdf.closed()?)?, listed(&["a.txt"]), "{case}");
    }
    Ok(())
}

/// `/Pages` também é uma chave do dicionário `/Names`, com as páginas de um formulário.
#[test]
fn the_named_pages_are_not_the_pages_of_the_document() -> TestResult {
    let mut pdf = Written::document("/Names 20 0 R", CLIP);
    pdf.attachment(10, "a.txt");
    pdf.object(20, "<</Pages 21 0 R/EmbeddedFiles<</Names[(b)30 0 R]>>>>");
    pdf.object(21, "<</Names[(p)3 0 R]>>");
    pdf.attachment(30, "b.txt");
    assert_eq!(listing(&pdf.closed()?)?, listed(&["b.txt", "a.txt"]));
    Ok(())
}

#[test]
fn an_annotation_may_cite_its_subtype() -> TestResult {
    let mut pdf = Written::document("", "/Annots[<</Subtype 4 0 R/FS 10 0 R>>]");
    pdf.object(4, "/FileAttachment");
    pdf.attachment(10, "a.txt");
    assert_eq!(listing(&pdf.closed()?)?, listed(&["a.txt"]));
    Ok(())
}

/// O PDF híbrido dá por livre, na tabela em texto, o que só a comprimida sabe onde está
/// (PDF 32000-1 §7.5.8.4).
#[test]
fn a_hybrid_file_lists_what_the_old_table_hides() -> TestResult {
    let mut pdf = Written::tree("", "3 0 R", 1);
    pdf.attachment(10, "a.txt");
    let page = format!("3 0 <</Type/Page/Parent 2 0 R{CLIP}>>");
    pdf.object(20, deflated("/Type/ObjStm/N 1/First 4", page.as_bytes())?);
    pdf.close_with_hidden(3, "3 1\n0000000000 65535 f \n")?;
    assert_eq!(listing(&pdf.bytes)?, listed(&["a.txt"]));
    Ok(())
}

/// O objeto está onde a tabela diz, e não se lê. Uma referência a ele não é como a que leva a
/// um objeto apagado.
#[test]
fn an_object_that_was_damaged_is_not_an_object_that_was_deleted() -> TestResult {
    let mut pdf = Written::document("", "/Annots[4 0 R 5 0 R]");
    pdf.object(4, "<</Type/Annot/Subtype/FileAttachment/FS 10 0 R>>");
    pdf.attachment(10, "a.txt");
    let whole = pdf.closed()?;
    assert_eq!(listing(&whole)?, listed(&["a.txt"]), "a anotação 5 foi apagada");
    for (case, from, to) in [
        ("sem o começo", "<</Type/Annot/", "?????/Annot/"),
        ("sem o número", "4 0 obj", "4 0 ???"),
    ] {
        assert_eq!(listing(&replaced(&whole, from, to)?)?, incomplete(&[]), "{case}");
    }
    Ok(())
}

#[test]
fn a_damaged_object_stream_makes_the_list_incomplete() -> TestResult {
    let clip = "4 0 <</Type/Annot/Subtype/FileAttachment/FS 10 0 R>>";
    let whole = deflated("/Type/ObjStm/N 1/First 4", clip.as_bytes())?;
    let mut damaged = whole.clone();
    let middle = damaged.len() - 40;
    damaged.splice(middle..middle + 8, [0; 8]);
    for (container, expected) in [(whole, listed(&["a.txt"])), (damaged, incomplete(&[]))] {
        let mut pdf = Written::document("", "/Annots[4 0 R]");
        pdf.attachment(10, "a.txt");
        pdf.object(20, container);
        pdf.close_with_hidden(4, "")?;
        assert_eq!(listing(&pdf.bytes)?, expected);
    }
    Ok(())
}

/// Do arquivo cortado sobra a tabela da gravação anterior, que não sabe do que veio depois.
#[test]
fn an_update_that_lost_its_end_is_still_read() -> TestResult {
    let mut pdf = Written::document("", "");
    pdf.close("", "")?;
    pdf.object(1, format!("<</Type/Catalog/Pages 2 0 R{ASSOCIATED}>>"));
    pdf.attachment(10, "a.txt");
    assert_eq!(listing(&pdf.bytes)?, incomplete(&["a.txt"]));
    Ok(())
}

#[test]
fn a_file_cut_in_the_middle_says_the_list_is_incomplete() -> TestResult {
    let mut pdf = Written::document("", CLIP);
    pdf.attachment(10, "a.txt");
    pdf.object(12, format!("<</Length 300>>stream\n{}\nendstream", "x".repeat(300)));
    let whole = pdf.closed()?;
    let cut = memchr::memmem::find(&whole, b"xxx").ok_or("o conteúdo")? + 100;
    assert_eq!(listing(whole.get(..cut).unwrap_or_default())?, incomplete(&["a.txt"]));
    Ok(())
}

/// Sem a tabela, os objetos se procuram pelo cabeçalho; o stream sem o fim dele não pode levar
/// os que vêm depois.
#[test]
fn a_stream_without_its_end_does_not_hide_the_objects_after_it() -> TestResult {
    let mut pdf = Written::document(ASSOCIATED, "");
    pdf.object(4, "<</Length 3>>stream\nabc\nendstre");
    pdf.attachment(10, "a.txt");
    let bytes = replaced(&pdf.closed()?, "\nxref\n", "\n????\n")?;
    let bytes = replaced(&bytes, "abc\nendstre\nendobj", "abc\n")?;
    assert_eq!(listing(&bytes)?.0, ["a.txt"]);
    Ok(())
}

/// Os objetos de um PDF anexado não são os do documento, mesmo quando só a varredura o lê e o
/// tamanho do anexo está noutro objeto.
#[test]
fn the_scan_does_not_enter_an_attached_pdf() -> TestResult {
    let mut attached = Written::new();
    attached.object(3, "<</Type/Page/Parent 2 0 R>>");
    attached.object(5, "<</Length 3>>stream\nabc\nendstream");
    attached.object(2, "<</Type/Pages/Kids[3 0 R]/Count 1>>");
    attached.object(1, "<</Type/Catalog/Pages 2 0 R>>");
    let attached = attached.closed()?;

    let mut pdf = Written::document(ASSOCIATED, "");
    pdf.object(10, filespec(10, "nota.pdf"));
    pdf.object(12, attached.len().to_string());
    pdf.object(
        11,
        [b"<</Length 12 0 R>>stream\n", attached.as_slice(), b"\nendstream"].concat(),
    );
    let start = pdf.bytes.len();
    let bytes = pdf.closed()?;
    let bytes = replaced(&bytes, &format!("startxref\n{start}\n"), "startxref\n5\n")?;

    let index = AttachmentIndex::open(&bytes, None)?;
    let attachment = index.attachments().next().ok_or("nenhum anexo")?;
    assert_eq!(attachment.name, "nota.pdf");
    let extracted = index.extract(&bytes, attachment.id, ExtractLimits::default())?;
    assert_eq!(extracted.bytes, attached);
    Ok(())
}

/// Sem filtro, o fim do conteúdo é o tamanho que o PDF diz. Se ele não confere, e há um
/// `endstream` antes, não há como saber qual dos dois vale.
#[test]
fn content_that_ends_before_its_declared_size_may_be_cut() -> TestResult {
    let mut attached = Written::document("", "/Contents 4 0 R");
    attached.object(4, "<</Length 3>>stream\nabc\nendstream");
    let attached = attached.closed()?;
    let head = format!("<</Length {}>>stream\n", attached.len() - 6);

    let mut pdf = Written::document(ASSOCIATED, "");
    pdf.object(10, filespec(10, "nota.pdf"));
    pdf.object(11, [head.as_bytes(), attached.as_slice(), b"\nendstream"].concat());
    let bytes = pdf.closed()?;
    let index = AttachmentIndex::open(&bytes, None)?;
    let attachment = index.attachments().next().ok_or("nenhum anexo")?;
    let extracted = index.extract(&bytes, attachment.id, ExtractLimits::default())?;
    assert_ne!(extracted.bytes, attached);
    assert_eq!(extracted.integrity, Integrity::Damaged);
    Ok(())
}

/// O custo de um stream de objetos é o que os filtros dele produzem, e não o pior caso.
#[test]
fn object_streams_with_two_filters_are_all_read() -> TestResult {
    const COUNT: u32 = 60;
    let mut cited = String::new();
    let mut rows = Vec::new();
    for number in 0..COUNT {
        write!(cited, "{} 0 R ", 200 + number)?;
        rows.extend_from_slice(&[2, u8::try_from(100 + number)?, 0]);
    }
    let mut pdf = Written::document(&format!("/AF[{cited}]"), "");
    pdf.object(11, "<</Length 2>>stream\noi\nendstream");
    // Um enchimento que não se comprime, como o que há num stream de objetos de verdade.
    let mut state = 1_u32;
    let filler: String = std::iter::repeat_with(|| {
        state = state.wrapping_mul(1_103_515_245).wrapping_add(12_345);
        format!("{state:08x}")
    })
    .take(4_000)
    .collect();
    for number in 0..COUNT {
        let name = format!("{number}.txt");
        let member = format!("{} 0 {}%{filler}\n", 200 + number, filespec(10, &name));
        let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(member.as_bytes())?;
        let mut hexadecimal = String::new();
        for byte in encoder.finish()? {
            write!(hexadecimal, "{byte:02x}")?;
        }
        let head = "<</Type/ObjStm/N 1/First 6/Filter[/ASCIIHexDecode/FlateDecode]";
        let length = hexadecimal.len() + 1;
        pdf.object(
            100 + number,
            format!("{head}/Length {length}>>stream\n{hexadecimal}>\nendstream"),
        );
    }
    let table = pdf.bytes.len();
    pdf.bytes.extend_from_slice(b"90 0 obj\n");
    pdf.bytes
        .extend_from_slice(&deflated("/Type/XRef/W[1 1 1]/Index[200 60]/Size 999", &rows)?);
    pdf.bytes.extend_from_slice(b"\nendobj\n");
    pdf.close("", &format!("/XRefStm {table}"))?;
    let (names, is_incomplete) = listing(&pdf.bytes)?;
    assert_eq!((names.len(), is_incomplete), (60, false));
    Ok(())
}
