//! A entrada hostil: cada teto corta com aviso, e nenhum arquivo pequeno vira muito trabalho.

use std::time::{Duration, Instant};

use super::{MAIN_TYPE, PNG, REL, TestResult, docx, docx_with, lines, odt, omitted, preview, word_paragraph, zip_of};
use crate::{Block, Limits, Omission, Preview, PreviewError, read, read_measured};

/// O tempo que nenhuma prévia passa nem de longe, mesmo sem otimização e com a máquina
/// ocupada; o trabalho quadrático nos casos daqui leva minutos.
const PATIENCE: Duration = Duration::from_mins(1);

/// A prévia de `bytes`, conferindo que ela não demora.
fn timely(bytes: &[u8]) -> Result<Preview, PreviewError> {
    let start = Instant::now();
    let result = preview(bytes);
    assert!(start.elapsed() < PATIENCE, "a prévia demorou {:?}", start.elapsed());
    result
}

/// Quantas células há nos blocos, em qualquer profundidade.
fn cells(blocks: &[Block]) -> usize {
    blocks
        .iter()
        .map(|block| match block {
            Block::Table(table) => table
                .rows
                .iter()
                .flat_map(|row| &row.cells)
                .map(|cell| 1 + cells(&cell.blocks))
                .sum(),
            Block::TextBox(blocks) => cells(blocks),
            Block::Paragraph(_) => 0,
        })
        .sum()
}

#[test]
fn a_zip_bomb_stops_at_the_decompression_limit() -> TestResult {
    // Poucos KB comprimidos, 4 MB descomprimidos, contra um teto de 1 MB por parte.
    let filler = format!("<w:p><w:r><w:t>{}</w:t></w:r></w:p>", " ".repeat(4 * 1024 * 1024));
    let bomb = docx(&filler, "", &[])?;
    assert!(bomb.len() < 64 * 1024, "o arquivo comprimido é pequeno");
    let limits = Limits {
        max_part_bytes: 1024 * 1024,
        ..Limits::default()
    };
    assert!(matches!(read(&bomb, &limits), Err(PreviewError::TooLarge { .. })));

    // Cada parte abaixo do teto, a soma acima.
    let filler = vec![0; 600 * 1024];
    let parts = docx("<w:p/>", "", &[("a.bin", &filler), ("b.bin", &filler)])?;
    let limits = Limits {
        max_total_bytes: 1024,
        ..Limits::default()
    };
    assert!(matches!(read(&parts, &limits), Err(PreviewError::TooLarge { .. })));
    Ok(())
}

#[test]
fn too_many_entries_are_refused_before_reading() -> TestResult {
    let names: Vec<String> = (0..20).map(|n| format!("f{n}")).collect();
    let entries: Vec<(&str, &[u8])> = names.iter().map(|name| (name.as_str(), b"".as_slice())).collect();
    let limits = Limits {
        max_entries: 10,
        ..Limits::default()
    };
    assert!(matches!(
        read(&zip_of(&entries)?, &limits),
        Err(PreviewError::TooLarge { .. })
    ));
    Ok(())
}

#[test]
fn a_dtd_is_refused_so_entities_never_expand() -> TestResult {
    let bytes = zip_of(&[
        (
            "[Content_Types].xml",
            format!(r#"<Types><Override PartName="/word/document.xml" ContentType="{MAIN_TYPE}"/></Types>"#).as_bytes(),
        ),
        (
            "_rels/.rels",
            format!(r#"<Relationships><Relationship Id="r" Type="{REL}/officeDocument" Target="word/document.xml"/></Relationships>"#)
                .as_bytes(),
        ),
        (
            "word/document.xml",
            br#"<?xml version="1.0"?><!DOCTYPE d [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;"><!ENTITY x SYSTEM "file:///C:/Windows/win.ini">]><d><body>&b;&x;</body></d>"#,
        ),
    ])?;
    assert!(matches!(preview(&bytes), Err(PreviewError::Xml { .. })));
    Ok(())
}

#[test]
fn deep_nesting_is_refused_or_cut_instead_of_overflowing_the_stack() -> TestResult {
    let nested = |depth: usize| {
        format!(
            "{}<w:p><w:r><w:t>fundo</w:t></w:r></w:p>{}<w:p><w:r><w:t>raso</w:t></w:r></w:p>",
            "<w:sdt><w:sdtContent>".repeat(depth),
            "</w:sdtContent></w:sdt>".repeat(depth)
        )
    };
    // Milhares de níveis: recusado antes do leitor de XML, que estouraria a pilha.
    assert!(matches!(
        preview(&docx(&nested(5_000), "", &[])?),
        Err(PreviewError::TooLarge { .. })
    ));

    // Dentro do teto do XML, mas abaixo do da travessia: o fundo fica de fora.
    let cut = preview(&docx(&nested(100), "", &[])?)?;
    assert!(cut.notes.truncated);
    assert_eq!(lines(&cut.blocks), ["raso"]);
    Ok(())
}

#[test]
fn text_and_block_limits_cut_the_preview() -> TestResult {
    let body = "<w:p><w:r><w:t>abcdefghij</w:t></w:r></w:p>".repeat(5);
    let bytes = docx(&body, "", &[])?;
    let short = read(
        &bytes,
        &Limits {
            max_text_chars: 15,
            ..Limits::default()
        },
    )?;
    assert!(short.notes.truncated);
    assert_eq!(lines(&short.blocks).concat().chars().count(), 15);

    let few = read(
        &bytes,
        &Limits {
            max_blocks: 2,
            ..Limits::default()
        },
    )?;
    assert!(few.notes.truncated);
    assert_eq!(few.blocks.len(), 2);
    Ok(())
}

#[test]
fn a_refused_part_still_counts_for_the_total() -> TestResult {
    // A mesma imagem gigante citada muitas vezes, e muitas gigantes diferentes: nenhuma entra,
    // e o que se descomprime para descobrir isso tem fim.
    let filler = vec![0_u8; 200 * 1024];
    let names: Vec<String> = (0..50).map(|n| format!("word/media/{n}.png")).collect();
    let parts: Vec<(&str, &[u8])> = names.iter().map(|name| (name.as_str(), filler.as_slice())).collect();
    let rels = (0..50)
        .map(|n| format!(r#"<Relationship Id="i{n}" Type="{REL}/image" Target="media/{n}.png"/>"#))
        .collect::<Vec<_>>()
        .concat();
    let body: String = (0..50)
        .map(|n| format!(r#"<w:p><w:r><w:drawing><a:blip r:embed="i{n}"/></w:drawing></w:r></w:p>"#).repeat(20))
        .collect();
    let limits = Limits {
        max_total_bytes: 1024 * 1024,
        max_image_bytes: 100 * 1024,
        ..Limits::default()
    };
    let preview = read(&docx(&body, &rels, &parts)?, &limits)?;
    assert!(preview.images.is_empty());
    assert_eq!(omitted(&preview), [(Omission::Image, 1000)]);
    Ok(())
}

#[test]
fn the_cost_of_a_reading_is_told_even_when_it_fails() -> TestResult {
    let image = vec![0_u8; 200 * 1024];
    let rels = format!(r#"<Relationship Id="i" Type="{REL}/image" Target="i.png"/>"#);
    let body = r#"<w:p><w:r><w:t>texto</w:t><w:drawing><a:blip r:embed="i"/></w:drawing></w:r></w:p>"#;
    let bytes = docx(body, &rels, &[("word/i.png", &image)])?;
    let cost = |limits: Limits| {
        let (preview, inflated) = read_measured(&bytes, &limits);
        (preview.is_ok(), inflated)
    };

    let (read, whole) = cost(Limits::default());
    assert!(read && whole > 200 * 1024);
    let text_only = Limits {
        max_images: 0,
        ..Limits::default()
    };
    let (read, text) = cost(text_only);
    assert!(
        read && text > 0 && text < 20 * 1024,
        "sem imagens, elas não se descomprimem"
    );
    let short = Limits {
        max_total_bytes: 100,
        ..Limits::default()
    };
    assert_eq!(cost(short), (false, 100), "a que falha gastou o que tinha");
    assert_eq!(read_measured(b"nem ZIP", &Limits::default()).1, 0);
    Ok(())
}

#[test]
fn an_image_cited_without_end_is_drawn_a_limited_number_of_times() -> TestResult {
    let rels = format!(r#"<Relationship Id="i" Type="{REL}/image" Target="i.png"/>"#);
    let body = format!(
        "<w:p>{}</w:p>",
        r#"<w:r><w:drawing><a:blip r:embed="i"/></w:drawing></w:r>"#.repeat(3000)
    );
    let preview = timely(&docx(&body, &rels, &[("word/i.png", PNG)])?)?;
    assert_eq!(preview.images.len(), 1);
    assert_eq!(omitted(&preview), [(Omission::Image, 2000)]);
    Ok(())
}

#[test]
fn nested_repeats_never_multiply() -> TestResult {
    let mut table = "<text:p>x</text:p>".to_owned();
    for _ in 0..6 {
        table = format!(
            r#"<table:table><table:table-row table:number-rows-repeated="64"><table:table-cell table:number-columns-repeated="64">{table}</table:table-cell></table:table-row></table:table>"#
        );
    }
    let preview = timely(&odt("", &table, &[])?)?;
    assert!(preview.notes.truncated);
    assert!(cells(&preview.blocks) <= Limits::default().max_cells);
    Ok(())
}

#[test]
fn a_huge_merged_column_is_resolved_in_one_pass() -> TestResult {
    let row = "<w:tr><w:tc><w:tcPr><w:vMerge/></w:tcPr></w:tc></w:tr>";
    let body = format!("<w:tbl>{}</w:tbl>", row.repeat(150_000));
    let preview = timely(&docx(&body, "", &[])?)?;
    assert!(preview.notes.truncated);
    Ok(())
}

#[test]
fn a_marker_has_a_maximum_length() -> TestResult {
    let long = "x".repeat(100_000);
    let numbering = format!(
        r#"<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:lvlText w:val="%1{long}"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>"#
    );
    let item = word_paragraph(r#"<w:numPr><w:numId w:val="1"/></w:numPr>"#, "a");
    let bytes = docx_with(&item.repeat(1000), &[("numbering", "numbering", &numbering)])?;
    let preview = timely(&bytes)?;
    assert!(preview.notes.truncated);
    let longest = lines(&preview.blocks).iter().map(|line| line.chars().count()).max();
    assert!(longest <= Some(Limits::default().max_marker_chars + 2));
    Ok(())
}

#[test]
fn open_fields_and_notes_do_not_pile_up() -> TestResult {
    let open = r#"<w:r><w:fldChar w:fldCharType="begin"/><w:fldChar w:fldCharType="separate"/><w:t>x</w:t></w:r>"#;
    let marks = r#"<w:footnoteReference w:id="1" w:customMarkFollows="1"/>"#;
    let body = format!("<w:p>{}<w:r>{}</w:r></w:p>", open.repeat(50_000), marks.repeat(50_000));
    let preview = timely(&docx(&body, "", &[])?)?;
    assert_eq!(preview.footnotes.len(), 1, "a nota citada muitas vezes é uma só");
    assert!(lines(&preview.blocks)[0].starts_with("xxx"));
    Ok(())
}

#[test]
fn attributes_and_namespaces_have_a_limit() -> TestResult {
    let attributes = (0..30_000)
        .map(|n| format!(r#" a{n}="1""#))
        .collect::<Vec<_>>()
        .concat();
    let crowded = docx(&format!("<w:p{attributes}/>"), "", &[])?;
    assert!(matches!(timely(&crowded), Err(PreviewError::TooLarge { .. })));

    let namespaces = (0..30_000)
        .map(|n| format!(r#" xmlns:n{n}="urn:{n}""#))
        .collect::<Vec<_>>()
        .concat();
    let crowded = docx(&format!("<w:p{namespaces}/>"), "", &[])?;
    assert!(matches!(timely(&crowded), Err(PreviewError::TooLarge { .. })));
    Ok(())
}
