//! O conteúdo do `.odt`: nada do que está escrito some calado.

use super::{PNG, TestResult, lines, odt, odt_styles, omitted, paragraphs, plain, preview};
use crate::{Align, Block, FootnoteKind, Format, ImageType, Inline, Marks, Omission, PageScope, PreviewError, Role};

#[test]
fn it_resolves_automatic_styles_headings_and_whitespace() -> TestResult {
    let automatic = r#"
        <style:style style:name="T1" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style>
        <style:style style:name="T2" style:family="text" style:parent-style-name="T1"><style:text-properties fo:font-style="italic"/></style:style>
        <style:style style:name="P1" style:family="paragraph"><style:paragraph-properties fo:text-align="justify"/></style:style>"#;
    let body = r#"
        <text:h text:outline-level="2">Cláusula</text:h>
        <text:p text:style-name="P1">
            um   <text:span text:style-name="T2">forte</text:span><text:s text:c="3"/>dois<text:tab/>três<text:line-break/>&lt;b&gt;
            <text:note><text:note-body><text:p>nota de rodapé</text:p></text:note-body></text:note>
        </text:p>"#;
    let preview = preview(&odt(automatic, body, &[])?)?;

    assert_eq!(preview.format, Format::Odt);
    let found = paragraphs(&preview.blocks);
    assert_eq!(found[0].role, Role::Heading(2));
    assert_eq!(found[1].align, Align::Justify);
    assert_eq!(plain(found[1]), "um forte   dois\ttrês\n<b> [nota 0]");
    assert!(found[1].inlines.contains(&Inline::Text {
        text: "forte".to_owned(),
        marks: Marks::BOLD.with(Marks::ITALIC, true)
    }));
    Ok(())
}

#[test]
fn character_formatting_is_resolved() -> TestResult {
    let style = |name: &str, props: &str| {
        format!(
            r#"<style:style style:name="{name}" style:family="text"><style:text-properties {props}/></style:style>"#
        )
    };
    let automatic = [
        style("Sobe", r#"style:text-position="super 58%""#),
        style("Desce", r#"style:text-position="-33% 58%""#),
        style("Linha", r#"style:text-position="0% 100%""#),
        style("Caixa", r#"fo:text-transform="uppercase""#),
        style("Risco", r#"style:text-line-through-style="solid""#),
        style("Simbolo", r#"style:font-name="Wingdings1""#),
        style("Some", r#"text:display="none""#),
    ]
    .concat();
    let span = |name: &str, text: &str| format!(r#"<text:span text:style-name="{name}">{text}</text:span>"#);
    let body = format!(
        "<text:p>x{}{}{}{}{}{}{}&#xE123;</text:p>",
        span("Sobe", "2"),
        span("Desce", "i"),
        span("Linha", "a"),
        span("Caixa", "b"),
        span("Risco", "c"),
        span("Simbolo", "&#xF0FE;"),
        span("Some", "oculto"),
    );
    let content = odt(&automatic, &body, &[])?;
    let shown = preview(&content)?;
    assert_eq!(lines(&shown.blocks), ["x^{2}_{i}abc[Symbol][Symbol]"]);
    let marks: Vec<Marks> = paragraphs(&shown.blocks)[0]
        .inlines
        .iter()
        .filter_map(|inline| match inline {
            Inline::Text { marks, .. } => Some(*marks),
            _ => None,
        })
        .collect();
    assert_eq!(marks[4..6], [Marks::CAPS, Marks::STRIKE]);
    assert_eq!(omitted(&shown), [(Omission::Symbol, 2), (Omission::HiddenText, 1)]);
    Ok(())
}

#[test]
fn a_link_says_where_it_goes_when_its_text_does_not() -> TestResult {
    let body = r##"
        <text:p>Veja <text:a xlink:href="https://exemplo.gov.br/edital">o edital</text:a>.</text:p>
        <text:p><text:a xlink:href="https://exemplo.gov.br/">exemplo.gov.br</text:a></text:p>
        <text:p><text:a xlink:href="#clausula">cláusula 2</text:a></text:p>"##;
    let preview = preview(&odt("", body, &[])?)?;
    assert_eq!(
        lines(&preview.blocks),
        [
            "Veja o edital <https://exemplo.gov.br/edital>.",
            "exemplo.gov.br",
            "cláusula 2"
        ]
    );
    Ok(())
}

#[test]
fn boxes_shapes_and_groups_show_their_text() -> TestResult {
    let body = "
        <text:p>âncora<draw:frame><draw:text-box><text:p>caixa</text:p></draw:text-box></draw:frame></text:p>
        <text:p><draw:g><svg:title>título do grupo</svg:title><draw:custom-shape><text:p>forma</text:p><draw:enhanced-geometry/></draw:custom-shape><draw:line/></draw:g></text:p>
        <draw:frame><draw:text-box><text:p>na página</text:p></draw:text-box></draw:frame>
        <draw:rect/>";
    let preview = preview(&odt("", body, &[])?)?;
    assert_eq!(
        lines(&preview.blocks),
        ["âncora", "[caixa]", "[Drawing]", "[forma]", "[na página]", "[Drawing]"]
    );
    assert_eq!(omitted(&preview), [(Omission::Drawing, 2)]);
    Ok(())
}

#[test]
fn revisions_show_what_was_inserted_and_what_was_deleted() -> TestResult {
    let change =
        |id: &str, content: &str| format!(r#"<text:changed-region xml:id="{id}">{content}</text:changed-region>"#);
    let info = "<office:change-info><creator>Fulana</creator></office:change-info>";
    let body = [
        "<text:tracked-changes>",
        &change(
            "c1",
            &format!("<text:deletion>{info}<text:p>30</text:p></text:deletion>"),
        ),
        &change("c2", &format!("<text:insertion>{info}</text:insertion>")),
        &change(
            "c3",
            &format!("<text:deletion>{info}<text:p>cláusula</text:p></text:deletion>"),
        ),
        &change("c4", &format!("<text:format-change>{info}</text:format-change>")),
        "</text:tracked-changes>",
        r#"<text:p>prazo de <text:change text:change-id="c1"/><text:change-start text:change-id="c2"/>60</text:p>"#,
        r#"<text:p>dias<text:change-end text:change-id="c2"/> úteis<text:change-start text:change-id="c4"/>.</text:p>"#,
        r#"<text:change text:change-id="c3"/><text:change text:change-id="c3"/>"#,
    ]
    .concat();
    let preview = preview(&odt("", &body, &[])?)?;
    assert_eq!(
        lines(&preview.blocks),
        ["prazo de -{30}+{60}", "+{dias} úteis.", "-{cláusula}"],
        "a exclusão aparece uma vez, no lugar dela, e o autor da revisão não é texto"
    );
    assert!(preview.notes.tracked_changes);
    Ok(())
}

#[test]
fn notes_and_comments_are_not_lost() -> TestResult {
    let note = |class: &str, citation: &str, text: &str| {
        format!(
            r#"<text:note text:note-class="{class}"><text:note-citation>{citation}</text:note-citation><text:note-body><text:p>{text}</text:p></text:note-body></text:note>"#
        )
    };
    let body = format!(
        "<text:p>a{}{}<office:annotation><text:p>comentário</text:p></office:annotation>b</text:p>",
        note("footnote", "1", "de rodapé"),
        note("endnote", "i", "de fim"),
    );
    let preview = preview(&odt("", &body, &[])?)?;
    assert_eq!(lines(&preview.blocks), ["a[nota 0][nota 1]b"]);
    let notes: Vec<_> = preview
        .footnotes
        .iter()
        .map(|note| (note.kind, note.label.as_deref(), lines(&note.blocks).concat()))
        .collect();
    assert_eq!(
        notes,
        [
            (FootnoteKind::Footnote, Some("1"), "de rodapé".to_owned()),
            (FootnoteKind::Endnote, Some("i"), "de fim".to_owned())
        ]
    );
    assert_eq!(omitted(&preview), [(Omission::Comment, 1)]);
    Ok(())
}

#[test]
fn fields_show_their_text_and_never_a_script() -> TestResult {
    let body = r#"<text:p><text:title>Minuta</text:title> de <text:date>1/2/2024</text:date>, p. <text:page-number>3</text:page-number><text:page-count/><text:script script:language="JavaScript" xmlns:script="urn:s">alert(1)</text:script><text:variable-set text:display="none">x</text:variable-set><text:hidden-text text:is-hidden="true">y</text:hidden-text> <text:ruby><text:ruby-base>base</text:ruby-base><text:ruby-text>leitura</text:ruby-text></text:ruby></text:p>
        <text:table-of-content><text:table-of-content-source><text:index-title-template>molde</text:index-title-template></text:table-of-content-source><text:index-body><text:p>1. Objeto</text:p></text:index-body></text:table-of-content>
        <text:p><text:hidden-paragraph text:is-hidden="true"/>parágrafo oculto</text:p>"#;
    let preview = preview(&odt("", body, &[])?)?;
    assert_eq!(
        lines(&preview.blocks),
        ["Minuta de 1/2/2024, p. 3[páginas] base (leitura)", "1. Objeto"]
    );
    assert_eq!(omitted(&preview), [(Omission::HiddenText, 2)]);
    Ok(())
}

#[test]
fn headers_and_footers_come_from_the_master_pages_in_use() -> TestResult {
    let region =
        |name: &str, more: &str, text: &str| format!("<style:{name} {more}><text:p>{text}</text:p></style:{name}>");
    let master = |name: &str, more: &str, content: &str| {
        format!(r#"<style:master-page style:name="{name}" {more}>{content}</style:master-page>"#)
    };
    let page = "Página <text:page-number>1</text:page-number> de <text:page-count>9</text:page-count>";
    let masters = [
        master(
            "Standard",
            "",
            &[
                region("header", "", "Processo 0001"),
                region("header-first", "", "Capa"),
                region("header-left", r#"style:display="false""#, "desligado"),
                region("footer", "", page),
            ]
            .concat(),
        ),
        master(
            "Anexo",
            r#"style:next-style-name="Depois""#,
            &region("header", "", "Anexo"),
        ),
        master("Depois", "", &region("header", "", "Processo 0001")),
        master("SemUso", "", &region("header", "", "de ninguém")),
    ]
    .concat();
    let styles = odt_styles("", &masters);
    let automatic = r#"<style:style style:name="P1" style:family="paragraph" style:master-page-name="Anexo"/>"#;
    let body = r#"<text:p>corpo</text:p><text:p text:style-name="P1">anexo</text:p>"#;
    let preview = preview(&odt(automatic, body, &[("styles.xml", styles.as_bytes())])?)?;

    let headers: Vec<_> = preview
        .headers
        .iter()
        .map(|region| (region.scope, lines(&region.blocks).concat()))
        .collect();
    assert_eq!(
        headers,
        [
            (PageScope::All, "Processo 0001".to_owned()),
            (PageScope::First, "Capa".to_owned()),
            (PageScope::All, "Anexo".to_owned())
        ]
    );
    assert_eq!(lines(&preview.footers[0].blocks), ["Página [página] de [páginas]"]);
    Ok(())
}

#[test]
fn tables_skip_covered_cells_and_cap_repeats() -> TestResult {
    let body = r#"<table:table>
        <table:table-column table:number-columns-repeated="2"/>
        <table:table-header-rows><table:table-row>
            <table:table-cell table:number-columns-spanned="2"><text:p>título</text:p></table:table-cell><table:covered-table-cell/>
        </table:table-row></table:table-header-rows>
        <table:table-row table:number-rows-repeated="1000000"><table:table-cell/><table:table-cell/></table:table-row>
    </table:table>"#;
    let preview = preview(&odt("", body, &[])?)?;

    assert!(
        !preview.notes.truncated,
        "cortar linhas vazias não tira nada de ninguém"
    );
    let [Block::Table(table)] = preview.blocks.as_slice() else {
        return Err("esperava uma tabela".into());
    };
    assert_eq!(table.rows[0].cells.len(), 1, "a célula coberta não entra");
    assert_eq!(table.rows[0].cells[0].col_span, 2);
    assert_eq!(table.rows.len(), 65, "a repetição tem teto");
    Ok(())
}

#[test]
fn a_repeated_row_repeats_its_content_but_not_its_numbers() -> TestResult {
    let automatic = r#"<text:list-style style:name="L"><text:list-level-style-number text:level="1" style:num-format="1"/></text:list-style>"#;
    let numbered = r#"<text:list text:style-name="L"><text:list-item><text:p>x</text:p></text:list-item></text:list>"#;
    let table = |times: u32| {
        format!(
            r#"<table:table><table:table-row table:number-rows-repeated="{times}"><table:table-cell>{numbered}</table:table-cell><table:covered-table-cell><text:p>coberta</text:p></table:covered-table-cell></table:table-row></table:table>"#
        )
    };
    let twice = preview(&odt(automatic, &table(2), &[])?)?;
    assert_eq!(lines(&twice.blocks), ["|1→x|", "|? x|"]);
    assert!(!twice.notes.truncated);
    assert_eq!(omitted(&twice), [(Omission::Number, 1), (Omission::HiddenText, 1)]);

    let many = preview(&odt(automatic, &table(1000), &[])?)?;
    assert!(many.notes.truncated, "o corte de linhas com texto é avisado");
    Ok(())
}

#[test]
fn frames_take_the_first_drawable_image() -> TestResult {
    let body = r#"<text:p>
        <draw:frame><draw:image xlink:href="Pictures/x.svg"/><draw:image xlink:href="Pictures/x.png"/></draw:frame>
        <draw:frame><draw:image xlink:href="https://exemplo.invalido/y.png"/></draw:frame>
        <draw:frame><draw:image xlink:href="../fora.png"/></draw:frame>
        <draw:frame><draw:object xlink:href="./Object 1"/></draw:frame>
    </text:p>"#;
    let preview = preview(&odt(
        "",
        body,
        &[
            ("Pictures/x.svg", b"<svg onload=\"alert(1)\"/>"),
            ("Pictures/x.png", PNG),
        ],
    )?)?;
    assert_eq!(preview.images.len(), 1);
    assert_eq!(
        preview.images[0].kind,
        ImageType::Png,
        "o SVG não entra; o PNG substituto sim"
    );
    assert_eq!(
        lines(&preview.blocks),
        ["[imagem 0] [Image] [Image] [Object]"],
        "o endereço e o arquivo fora do pacote não são buscados"
    );
    Ok(())
}

#[test]
fn an_embedded_equation_is_named_as_such() -> TestResult {
    let manifest = br#"<manifest xmlns:manifest="urn:m"><file-entry manifest:full-path="Object 1/" manifest:media-type="application/vnd.oasis.opendocument.formula"/></manifest>"#;
    let body = r#"<text:p><draw:frame><draw:object xlink:href="./Object 1"/><draw:image xlink:href="./ObjectReplacements/Object 1"/></draw:frame></text:p>"#;
    let preview = preview(&odt("", body, &[("META-INF/manifest.xml", manifest)])?)?;
    assert_eq!(lines(&preview.blocks), ["[Equation]"]);
    Ok(())
}

#[test]
fn a_damaged_style_part_is_reported() -> TestResult {
    let preview = preview(&odt("", "<text:p>texto</text:p>", &[("styles.xml", b"<x")])?)?;
    assert_eq!(lines(&preview.blocks), ["texto"]);
    assert_eq!(omitted(&preview), [(Omission::Styles, 1)]);
    Ok(())
}

#[test]
fn encryption_and_macros_are_detected() -> TestResult {
    let manifest = br#"<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0">
        <manifest:file-entry manifest:full-path="content.xml"><manifest:encryption-data/></manifest:file-entry>
    </manifest:manifest>"#;
    let encrypted = odt("", "", &[("META-INF/manifest.xml", manifest)])?;
    assert!(matches!(preview(&encrypted), Err(PreviewError::Encrypted)));

    let with_macro = preview(&odt(
        "",
        "<text:p>x</text:p>",
        &[
            ("Basic/script-lc.xml", b"<x/>"),
            ("Basic/Standard/Module1.xml", b"<x/>"),
        ],
    )?)?;
    assert!(with_macro.notes.has_macros);

    let only_index = preview(&odt("", "<text:p>x</text:p>", &[("Basic/script-lc.xml", b"<x/>")])?)?;
    assert!(
        !only_index.notes.has_macros,
        "o índice vazio de bibliotecas não é macro"
    );
    Ok(())
}
