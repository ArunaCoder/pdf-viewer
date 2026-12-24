//! A numeração do `.docx`. O número errado de uma cláusula é o pior defeito da prévia: cada
//! caso daqui ou tem o número que o Word mostra, ou não tem número nenhum.

use std::error::Error;

use super::{TestResult, docx, docx_with, lines, omitted, preview, word_paragraph};
use crate::{Omission, Preview};

/// Um nível de lista que começa em 1.
fn level(index: u8, format: &str, text: &str, more: &str) -> String {
    format!(
        r#"<w:lvl w:ilvl="{index}"><w:start w:val="1"/><w:numFmt w:val="{format}"/><w:lvlText w:val="{text}"/>{more}</w:lvl>"#
    )
}

fn definition(id: u8, content: &str) -> String {
    format!(r#"<w:abstractNum w:abstractNumId="{id}">{content}</w:abstractNum>"#)
}

fn list(id: u8, definition: u8, overrides: &str) -> String {
    format!(r#"<w:num w:numId="{id}"><w:abstractNumId w:val="{definition}"/>{overrides}</w:num>"#)
}

/// O recomeço que uma lista pede para um nível.
fn restart(index: u8, start: u8) -> String {
    format!(r#"<w:lvlOverride w:ilvl="{index}"><w:startOverride w:val="{start}"/></w:lvlOverride>"#)
}

/// `1.`, `1.1.`, `1.1.1.`: a numeração de um contrato.
fn clauses() -> String {
    [
        level(0, "decimal", "%1.", ""),
        level(1, "decimal", "%1.%2.", ""),
        level(2, "decimal", "%1.%2.%3.", ""),
    ]
    .concat()
}

fn item(list: u8, level: u8, text: &str) -> String {
    word_paragraph(
        &format!(r#"<w:numPr><w:ilvl w:val="{level}"/><w:numId w:val="{list}"/></w:numPr>"#),
        text,
    )
}

fn read(numbering: &str, styles: &str, body: &str) -> Result<Preview, Box<dyn Error>> {
    let parts = [("numbering", "numbering", numbering), ("styles", "styles", styles)];
    Ok(preview(&docx_with(body, &parts)?)?)
}

fn numbered(numbering: &str, styles: &str, body: &str) -> Result<Vec<String>, Box<dyn Error>> {
    Ok(lines(&read(numbering, styles, body)?.blocks))
}

#[test]
fn deeper_levels_restart_and_bullets_have_no_number() -> TestResult {
    let numbering = [
        definition(
            7,
            &[level(0, "decimal", "%1.", ""), level(1, "lowerLetter", "%1.%2)", "")].concat(),
        ),
        definition(8, &level(0, "bullet", "&#61623;", "")),
        list(1, 7, ""),
        list(2, 8, ""),
    ]
    .concat();
    let body = [
        item(1, 0, "um"),
        item(1, 1, "um-a"),
        item(1, 1, "um-b"),
        item(1, 0, "dois"),
        item(1, 1, "dois-a"),
        item(2, 0, "solto"),
        item(0, 0, "sem lista"),
        item(9, 0, "lista inexistente"),
    ]
    .concat();
    assert_eq!(
        numbered(&numbering, "", &body)?,
        [
            "1.→um",
            "1.a)→um-a",
            "1.b)→um-b",
            "2.→dois",
            "2.a)→dois-a",
            "•→solto",
            "sem lista",
            "lista inexistente"
        ]
    );
    Ok(())
}

#[test]
fn lists_of_the_same_definition_share_the_counter() -> TestResult {
    let numbering = [
        definition(1, &clauses()),
        list(1, 1, ""),
        list(2, 1, ""),
        list(3, 1, &restart(0, 10)),
        list(4, 1, &restart(0, 1)),
    ]
    .concat();
    let body = [
        item(1, 0, "a"),
        item(2, 0, "outra lista, mesma definição"),
        item(3, 0, "recomeço em 10"),
        item(3, 0, "b"),
        item(1, 0, "a primeira continua de onde a contagem está"),
        item(3, 0, "o recomeço só vale uma vez"),
        item(4, 0, "recomeço em 1"),
        item(4, 1, "c"),
    ]
    .concat();
    assert_eq!(
        numbered(&numbering, "", &body)?,
        [
            "1.→a",
            "2.→outra lista, mesma definição",
            "10.→recomeço em 10",
            "11.→b",
            "12.→a primeira continua de onde a contagem está",
            "13.→o recomeço só vale uma vez",
            "1.→recomeço em 1",
            "1.1.→c"
        ]
    );
    Ok(())
}

#[test]
fn a_list_can_replace_a_level_without_restarting() -> TestResult {
    let replaced = format!(
        r#"<w:lvlOverride w:ilvl="0">{}</w:lvlOverride>"#,
        level(0, "upperLetter", "%1-", "")
    );
    let numbering = [definition(1, &clauses()), list(1, 1, ""), list(2, 1, &replaced)].concat();
    let body = [item(1, 0, "a"), item(2, 0, "b"), item(1, 0, "c")].concat();
    assert_eq!(numbered(&numbering, "", &body)?, ["1.→a", "B-→b", "3.→c"]);
    Ok(())
}

#[test]
fn restart_rules_of_each_level_are_followed() -> TestResult {
    let rules = |second: &str, third: &str| {
        let definition = definition(
            1,
            &[
                level(0, "decimal", "%1.", ""),
                level(1, "decimal", "%1.%2.", second),
                level(2, "decimal", "%1.%2.%3.", third),
            ]
            .concat(),
        );
        [definition, list(1, 1, "")].concat()
    };
    let body = [0, 1, 2, 1, 2, 0, 1, 2].map(|level| item(1, level, "")).concat();

    let never = rules(r#"<w:lvlRestart w:val="0"/>"#, "");
    assert_eq!(
        numbered(&never, "", &body)?,
        ["1.→", "1.1.→", "1.1.1.→", "1.2.→", "1.2.1.→", "2.→", "2.3.→", "2.3.1.→"],
        "o nível que nunca recomeça"
    );
    let after_first = rules("", r#"<w:lvlRestart w:val="1"/>"#);
    assert_eq!(
        numbered(&after_first, "", &body)?,
        ["1.→", "1.1.→", "1.1.1.→", "1.2.→", "1.2.2.→", "2.→", "2.1.→", "2.1.1.→"],
        "o nível que só recomeça depois do primeiro"
    );
    Ok(())
}

#[test]
fn formats_gaps_and_legal_numbering_are_kept() -> TestResult {
    let custom = r#"<mc:AlternateContent><mc:Choice Requires="w14"><w:numFmt w:val="custom" w:format="001, 002, 003, ..."/></mc:Choice><mc:Fallback><w:numFmt w:val="decimal"/></mc:Fallback></mc:AlternateContent>"#;
    let numbering = [
        definition(
            1,
            &[
                level(0, "upperRoman", "Art. %1", r#"<w:suff w:val="space"/>"#),
                level(
                    1,
                    "decimalZero",
                    "Seção %1.%2",
                    r#"<w:isLgl/><w:suff w:val="nothing"/>"#,
                ),
                level(2, "lowerLetter", "(%3)", ""),
            ]
            .concat(),
        ),
        definition(2, &level(0, "ordinal", "Cláusula %1", r#"<w:rPr><w:caps/></w:rPr>"#)),
        definition(
            3,
            &format!(r#"<w:lvl w:ilvl="0"><w:start w:val="1"/>{custom}<w:lvlText w:val="%1"/></w:lvl>"#),
        ),
        definition(4, &level(0, "none", "Parágrafo único.", "")),
        list(1, 1, ""),
        list(2, 2, ""),
        list(3, 3, ""),
        list(4, 4, ""),
    ]
    .concat();
    let styles =
        r#"<w:docDefaults><w:rPrDefault><w:rPr><w:lang w:val="pt-BR"/></w:rPr></w:rPrDefault></w:docDefaults>"#;
    let body = [
        item(1, 0, "a"),
        item(1, 0, "b"),
        item(1, 1, " c"),
        item(1, 2, "d"),
        item(2, 0, "e"),
        item(3, 0, "f"),
        item(4, 0, "g"),
    ]
    .concat();
    assert_eq!(
        numbered(&numbering, styles, &body)?,
        [
            "Art. I a",
            "Art. II b",
            "Seção 2.01 c",
            "(a)→d",
            "CLÁUSULA 1º→e",
            "001→f",
            "Parágrafo único.→g"
        ]
    );
    Ok(())
}

#[test]
fn numbering_comes_from_the_style_and_its_ancestors() -> TestResult {
    let style = |id: &str, based_on: &str, numbering: &str| {
        format!(
            r#"<w:style w:type="paragraph" w:styleId="{id}"><w:basedOn w:val="{based_on}"/><w:pPr><w:numPr>{numbering}</w:numPr></w:pPr></w:style>"#
        )
    };
    let styles = [
        style("Clausula", "", r#"<w:numId w:val="1"/>"#),
        style("Subclausula", "Clausula", r#"<w:ilvl w:val="1"/>"#),
        style("Neta", "Subclausula", ""),
        style("SemNumero", "Clausula", r#"<w:numId w:val="0"/>"#),
    ]
    .concat();
    let numbering = [definition(1, &clauses()), list(1, 1, "")].concat();
    let paragraph = |style: &str, more: &str| word_paragraph(&format!(r#"<w:pStyle w:val="{style}"/>{more}"#), style);
    let body = [
        paragraph("Clausula", ""),
        paragraph("Subclausula", ""),
        paragraph("Neta", ""),
        paragraph("SemNumero", ""),
        paragraph("Clausula", r#"<w:numPr><w:ilvl w:val="1"/></w:numPr>"#),
        paragraph("Clausula", r#"<w:numPr><w:numId w:val="0"/></w:numPr>"#),
        paragraph("Clausula", ""),
    ]
    .concat();
    assert_eq!(
        numbered(&numbering, &styles, &body)?,
        [
            "1.→Clausula",
            "1.1.→Subclausula",
            "1.2.→Neta",
            "SemNumero",
            "1.3.→Clausula",
            "Clausula",
            "2.→Clausula"
        ]
    );
    Ok(())
}

#[test]
fn a_level_linked_to_a_style_needs_to_agree_with_it() -> TestResult {
    let styles = |level: &str| {
        format!(
            r#"<w:style w:type="paragraph" w:styleId="S"><w:pPr><w:numPr>{level}<w:numId w:val="1"/></w:numPr></w:pPr></w:style>"#
        )
    };
    let linked = [
        level(0, "decimal", "%1.", ""),
        level(1, "decimal", "%1.%2.", r#"<w:pStyle w:val="S"/>"#),
    ]
    .concat();
    let numbering = [definition(1, &linked), list(1, 1, "")].concat();
    let body = [item(1, 0, "a"), word_paragraph(r#"<w:pStyle w:val="S"/>"#, "b")].concat();
    assert_eq!(
        numbered(&numbering, &styles(r#"<w:ilvl w:val="1"/>"#), &body)?,
        ["1.→a", "1.1.→b"]
    );
    assert_eq!(
        numbered(&numbering, &styles(""), &body)?,
        ["1.→a", "? b"],
        "cada editor usaria um dos dois níveis"
    );
    Ok(())
}

#[test]
fn a_definition_can_follow_a_numbering_style() -> TestResult {
    let numbering = [
        definition(1, &format!(r#"<w:styleLink w:val="Lista"/>{}"#, clauses())),
        definition(2, r#"<w:numStyleLink w:val="Lista"/>"#),
        list(1, 1, ""),
        list(2, 2, ""),
    ]
    .concat();
    let alone = [item(2, 0, "a"), item(2, 1, "b")].concat();
    assert_eq!(numbered(&numbering, "", &alone)?, ["1.→a", "1.1.→b"]);

    let mixed = [item(1, 0, "a"), item(2, 0, "b")].concat();
    assert_eq!(
        numbered(&numbering, "", &mixed)?,
        ["1.→a", "? b"],
        "duas definições do mesmo estilo podem ser uma lista só ou duas"
    );
    Ok(())
}

#[test]
fn a_number_that_editors_disagree_on_is_not_shown() -> TestResult {
    let numbering = [
        definition(1, &clauses()),
        list(1, 1, ""),
        list(2, 1, &[restart(0, 7), restart(1, 3)].concat()),
    ]
    .concat();
    let shown = |items: &[(u8, u8)]| {
        let body: String = items.iter().map(|(list, level)| item(*list, *level, "")).collect();
        numbered(&numbering, "", &body)
    };
    assert_eq!(
        shown(&[(1, 0), (1, 2), (1, 1), (1, 0)])?,
        ["1.→", "1.1.1.→", "? ", "2.→"],
        "o nível pulado conta como usado? Depois de um item do nível de cima, já não importa"
    );
    assert_eq!(
        shown(&[(1, 0), (2, 1), (2, 0)])?,
        ["1.→", "? ", "? "],
        "a lista que chega num nível fundo pedindo recomeço no de cima"
    );
    assert_eq!(
        shown(&[(1, 0), (2, 0), (2, 1), (2, 0), (2, 0)])?,
        ["1.→", "7.→", "? ", "8.→", "9.→"],
        "o recomeço em 3 e o começo normal em 1"
    );
    assert_eq!(shown(&[(1, 0), (1, 5)])?, ["1.→", "? "], "nível sem definição");
    Ok(())
}

#[test]
fn a_number_that_cannot_be_written_is_not_invented() -> TestResult {
    let numbering = [
        definition(1, &level(0, "japaneseCounting", "%1", "")),
        definition(
            2,
            &[level(0, "bullet", "-", ""), level(1, "decimal", "%1.%2", "")].concat(),
        ),
        definition(3, &level(0, "decimal", "%1.%2", "")),
        list(1, 1, ""),
        list(2, 2, ""),
        list(3, 3, ""),
    ]
    .concat();
    let body = [item(1, 0, "a"), item(2, 0, "b"), item(2, 1, "c"), item(3, 0, "d")].concat();
    let preview = read(&numbering, "", &body)?;
    assert_eq!(lines(&preview.blocks), ["? a", "-→b", "? c", "? d"]);
    assert_eq!(omitted(&preview), [(Omission::Number, 3)]);
    Ok(())
}

#[test]
fn a_damaged_numbering_part_never_drops_the_numbers_silently() -> TestResult {
    let rels = r#"<Relationship Id="n" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>"#;
    let bytes = docx(&item(1, 0, "a"), rels, &[("word/numbering.xml", b"<w:numbering>")])?;
    let preview = preview(&bytes)?;
    assert_eq!(lines(&preview.blocks), ["? a"]);
    assert_eq!(omitted(&preview), [(Omission::Number, 1)]);
    Ok(())
}

#[test]
fn empty_items_count_and_hidden_ones_leave_a_doubt() -> TestResult {
    let numbering = [definition(1, &clauses()), list(1, 1, "")].concat();
    let numbering_of = r#"<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>"#;
    let empty = format!("<w:p><w:pPr>{numbering_of}</w:pPr></w:p>");
    let hidden = format!(
        "<w:p><w:pPr>{numbering_of}<w:rPr><w:vanish/></w:rPr></w:pPr><w:r><w:rPr><w:vanish/></w:rPr><w:t>oculto</w:t></w:r></w:p>"
    );
    let body = [item(1, 0, "a"), empty, item(1, 0, "b"), hidden, item(1, 0, "c")].concat();
    assert_eq!(numbered(&numbering, "", &body)?, ["1.→a", "2.→", "3.→b", "? c"]);
    Ok(())
}

#[test]
fn revisions_are_numbered_as_if_accepted() -> TestResult {
    let numbering = [definition(1, &clauses()), list(1, 1, "")].concat();
    let item_with = |mark: &str, content: &str| {
        format!(
            r#"<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:rPr>{mark}</w:rPr></w:pPr>{content}</w:p>"#
        )
    };
    let body = [
        item(1, 0, "a"),
        item_with(
            "<w:del/>",
            "<w:del><w:r><w:delText>cláusula excluída</w:delText></w:r></w:del>",
        ),
        item_with("<w:ins/>", "<w:ins><w:r><w:t>cláusula incluída</w:t></w:r></w:ins>"),
        item_with("<w:del/>", "<w:r><w:t>junta-se </w:t></w:r>"),
        item(1, 0, "à seguinte"),
        item(1, 0, "b"),
    ]
    .concat();
    let preview = read(&numbering, "", &body)?;
    assert_eq!(
        lines(&preview.blocks),
        [
            "1.→a",
            "-{cláusula excluída}",
            "2.→+{cláusula incluída}",
            "3.→junta-se à seguinte",
            "4.→b"
        ]
    );
    assert!(preview.notes.tracked_changes);
    Ok(())
}

#[test]
fn boxes_and_notes_count_apart_from_the_text() -> TestResult {
    let numbering = [
        definition(1, &clauses()),
        definition(2, &level(0, "lowerLetter", "%1)", "")),
        list(1, 1, ""),
        list(2, 2, ""),
    ]
    .concat();
    let text_box = |content: &str| {
        format!(
            "<w:p><w:r><w:pict><v:textbox><w:txbxContent>{content}</w:txbxContent></v:textbox></w:pict></w:r></w:p>"
        )
    };
    let body = [
        item(1, 0, "a"),
        text_box(&[item(1, 0, "x"), item(2, 0, "y"), item(2, 0, "z")].concat()),
        item(1, 0, "b"),
    ]
    .concat();
    assert_eq!(
        numbered(&numbering, "", &body)?,
        ["1.→a", "", "[? x / a)→y / b)→z]", "2.→b"],
        "a caixa não mexe na contagem do texto; a lista dividida com ele não tem número certo"
    );
    Ok(())
}

#[test]
fn a_gap_in_the_document_ends_the_certainty_of_the_numbers() -> TestResult {
    let numbering = [definition(1, &clauses()), list(1, 1, "")].concat();
    let deep = format!(
        "{}{}{}",
        "<w:sdt><w:sdtContent>".repeat(100),
        item(1, 0, "fundo demais"),
        "</w:sdtContent></w:sdt>".repeat(100)
    );
    let body = [item(1, 0, "a"), deep, item(1, 0, "b")].concat();
    let preview = read(&numbering, "", &body)?;
    assert!(preview.notes.truncated);
    assert_eq!(
        lines(&preview.blocks),
        ["1.→a", "? b"],
        "o que faltou podia ser um item"
    );
    Ok(())
}
