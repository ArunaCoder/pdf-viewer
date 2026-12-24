//! O conteúdo do `.docx`: nada do que está escrito some calado.

use super::{PNG, REL, TestResult, docx, docx_with, lines, omitted, paragraphs, plain, preview, word_paragraph};
use crate::{
    Align, Block, Footnote, FootnoteKind, Format, ImageType, Inline, Marks, Omission, PageScope, Preview, Role,
};

/// O corpo com um único parágrafo de conteúdo `content`.
fn one_paragraph(content: &str) -> Result<Preview, Box<dyn std::error::Error>> {
    Ok(preview(&docx(&format!("<w:p>{content}</w:p>"), "", &[])?)?)
}

/// As notas, uma linha para cada: a chamada e o texto.
fn notes(footnotes: &[Footnote]) -> Vec<String> {
    footnotes
        .iter()
        .map(|note| {
            let label = note.label.as_deref().unwrap_or("?");
            format!("{label}: {}", lines(&note.blocks).join(" / "))
        })
        .collect()
}

#[test]
fn paragraphs_keep_headings_marks_alignment_and_literal_text() -> TestResult {
    let styles = br#"<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:style w:type="paragraph" w:styleId="Ttulo1"><w:name w:val="heading 1"/></w:style>
        <w:style w:type="paragraph" w:styleId="Subtitulo"><w:name w:val="Sub"/><w:basedOn w:val="Ttulo1"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style>
    </w:styles>"#;
    let body = r#"
        <w:p><w:pPr><w:pStyle w:val="Ttulo1"/></w:pPr><w:r><w:t>Contrato</w:t></w:r></w:p>
        <w:p><w:pPr><w:pStyle w:val="Subtitulo"/><w:jc w:val="center"/></w:pPr><w:r><w:t>Partes</w:t></w:r></w:p>
        <w:p>
            <w:r><w:rPr><w:b/><w:i/></w:rPr><w:t xml:space="preserve">Forte </w:t></w:r>
            <w:r><w:rPr><w:b w:val="0"/><w:u w:val="single"/></w:rPr><w:t>sublinhado</w:t></w:r>
            <w:r><w:tab/><w:t>&lt;script&gt;alert(1)&lt;/script&gt;</w:t><w:br/><w:t>fim</w:t></w:r>
        </w:p>"#;
    let rels = format!(r#"<Relationship Id="rId9" Type="{REL}/styles" Target="styles.xml"/>"#);
    let preview = preview(&docx(body, &rels, &[("word/styles.xml", styles)])?)?;

    assert_eq!(preview.format, Format::Docx);
    let found = paragraphs(&preview.blocks);
    assert_eq!(found.len(), 3);
    assert_eq!(found[0].role, Role::Heading(1), "o nome do estilo diz que é título");
    assert_eq!(
        found[1].role,
        Role::Heading(2),
        "o nível de estrutura vence o do estilo-pai"
    );
    assert_eq!(found[1].align, Align::Center);
    assert_eq!(found[2].role, Role::Body);
    assert_eq!(
        found[2].inlines[0],
        Inline::Text {
            text: "Forte ".to_owned(),
            marks: Marks::BOLD.with(Marks::ITALIC, true)
        }
    );
    assert_eq!(
        found[2].inlines[1],
        Inline::Text {
            text: "sublinhado".to_owned(),
            marks: Marks::UNDERLINE
        }
    );
    assert_eq!(
        plain(found[2]),
        "Forte sublinhado\t<script>alert(1)</script>\nfim",
        "a marcação no texto chega como texto, nunca como elemento"
    );
    Ok(())
}

#[test]
fn styles_combine_as_the_editor_combines_them() -> TestResult {
    let styles = r#"
        <w:docDefaults><w:rPrDefault><w:rPr><w:i/></w:rPr></w:rPrDefault></w:docDefaults>
        <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:pPr><w:jc w:val="both"/></w:pPr></w:style>
        <w:style w:type="paragraph" w:styleId="Forte"><w:basedOn w:val="Normal"/><w:rPr><w:b/></w:rPr></w:style>
        <w:style w:type="character" w:styleId="Negrito"><w:rPr><w:b/><w:caps/></w:rPr></w:style>
        <w:style w:type="paragraph" w:styleId="A"><w:basedOn w:val="B"/><w:rPr><w:u w:val="single"/></w:rPr></w:style>
        <w:style w:type="paragraph" w:styleId="B"><w:basedOn w:val="A"/><w:rPr><w:strike/></w:rPr></w:style>"#;
    let run = |props: &str| format!("<w:r><w:rPr>{props}</w:rPr><w:t>x</w:t></w:r>");
    let paragraph = |style: &str, run: String| format!("<w:p><w:pPr>{style}</w:pPr>{run}</w:p>");
    let body = [
        paragraph("", run("")),
        paragraph(r#"<w:pStyle w:val="Forte"/>"#, run("")),
        paragraph(r#"<w:pStyle w:val="Forte"/>"#, run(r#"<w:rStyle w:val="Negrito"/>"#)),
        paragraph(
            r#"<w:pStyle w:val="Forte"/>"#,
            run(r#"<w:rStyle w:val="Negrito"/><w:b/>"#),
        ),
        paragraph(r#"<w:pStyle w:val="A"/>"#, run("")),
    ]
    .concat();
    let preview = preview(&docx_with(&body, &[("styles", "styles", styles)])?)?;

    let found = paragraphs(&preview.blocks);
    assert_eq!(found[0].align, Align::Justify, "o estilo padrão vale sem ser citado");
    let marks: Vec<Marks> = found
        .iter()
        .filter_map(|paragraph| match paragraph.inlines.first() {
            Some(Inline::Text { marks, .. }) => Some(*marks),
            _ => None,
        })
        .collect();
    let with = |marks: &[Marks]| marks.iter().fold(Marks::ITALIC, |all, mark| all.with(*mark, true));
    assert_eq!(marks[0], Marks::ITALIC, "o padrão do documento");
    assert_eq!(marks[1], with(&[Marks::BOLD]), "a marca herdada pela cadeia de estilos");
    assert_eq!(
        marks[2],
        with(&[Marks::CAPS]),
        "negrito no estilo do parágrafo e no do trecho se anulam"
    );
    assert_eq!(marks[3], with(&[Marks::CAPS, Marks::BOLD]), "a formatação direta vence");
    assert_eq!(
        marks[4],
        with(&[Marks::UNDERLINE, Marks::STRIKE]),
        "a cadeia cíclica de estilos termina"
    );
    Ok(())
}

#[test]
fn text_boxes_come_after_the_paragraph_that_anchors_them() -> TestResult {
    let shape = "<wps:wsp><wps:txbx><w:txbxContent><w:p><w:r><w:t>Contratada: Fulana</w:t></w:r></w:p></w:txbxContent></wps:txbx></wps:wsp>";
    let drawing = format!(
        "<w:drawing><wp:anchor><a:graphic><a:graphicData>{shape}</a:graphicData></a:graphic></wp:anchor></w:drawing>"
    );
    let legacy = "<w:pict><v:shape><v:textbox><w:txbxContent><w:p><w:r><w:t>Contratada: Fulana</w:t></w:r></w:p></w:txbxContent></v:textbox></v:shape></w:pict>";
    let body = format!(
        r#"<w:p><w:r><w:t>âncora</w:t></w:r><w:r><mc:AlternateContent><mc:Choice Requires="wps">{drawing}</mc:Choice><mc:Fallback>{legacy}</mc:Fallback></mc:AlternateContent></w:r></w:p>
        <w:p><w:r>{legacy}</w:r></w:p>
        <w:p><w:r><w:pict><v:shape><v:textpath string="MINUTA"/></v:shape></w:pict></w:r></w:p>"#
    );
    let preview = preview(&docx(&body, "", &[])?)?;
    assert_eq!(
        lines(&preview.blocks),
        [
            "âncora",
            "[Contratada: Fulana]",
            "",
            "[Contratada: Fulana]",
            "",
            "[MINUTA]"
        ],
        "a caixa nova e a cópia antiga dela são uma só; a marca d'água também é texto"
    );
    assert_eq!(omitted(&preview), []);
    Ok(())
}

#[test]
fn content_controls_and_wrappers_never_hide_their_text() -> TestResult {
    let row = |text: &str| {
        let paragraph = word_paragraph("", text);
        format!(
            "<w:sdt><w:sdtContent><w:tr><w:sdt><w:sdtContent><w:tc>{paragraph}</w:tc></w:sdtContent></w:sdt></w:tr></w:sdtContent></w:sdt>"
        )
    };
    let body = format!(
        "<w:sdt><w:sdtPr/><w:sdtContent>{}</w:sdtContent></w:sdt>
        <w:customXml><w:p><w:smartTag><w:r><w:t>João </w:t></w:r></w:smartTag><w:sdt><w:sdtContent><w:r><w:t>Pessoa</w:t></w:r></w:sdtContent></w:sdt><w:hyperlink><w:r><w:t> (link)</w:t></w:r></w:hyperlink></w:p></w:customXml>
        <w:tbl>{}{}</w:tbl>
        <futuro:bloco>{}</futuro:bloco>",
        word_paragraph("", "controle de bloco"),
        row("linha 1"),
        row("linha 2"),
        word_paragraph("", "elemento desconhecido"),
    );
    let preview = preview(&docx(&body, "", &[])?)?;
    assert_eq!(
        lines(&preview.blocks),
        [
            "controle de bloco",
            "João Pessoa (link)",
            "|linha 1|",
            "|linha 2|",
            "elemento desconhecido"
        ]
    );
    Ok(())
}

#[test]
fn a_link_says_where_it_goes_when_its_text_does_not() -> TestResult {
    let relation = |id: &str, target: &str| {
        format!(r#"<Relationship Id="{id}" Type="{REL}/hyperlink" Target="{target}" TargetMode="External"/>"#)
    };
    let link = |id: &str, text: &str| {
        format!(r#"<w:hyperlink r:id="{id}"><w:r><w:t xml:space="preserve">{text}</w:t></w:r></w:hyperlink>"#)
    };
    let long = format!("https://exemplo.gov.br/{}", "a".repeat(400));
    let rels = [
        relation("site", "https://www.exemplo.gov.br/"),
        relation("falso", "http://exemplo.gov.br.ataque.invalido"),
        relation("mail", "mailto:ouvidoria@exemplo.gov.br"),
        relation("inverte", "https://a.invalido/\u{202E}fdp"),
        relation("longo", &long),
    ]
    .concat();
    let body = [
        format!(
            "<w:p><w:r><w:t>Veja </w:t></w:r>{}<w:r><w:t>.</w:t></w:r></w:p>",
            link("site", "o edital")
        ),
        format!("<w:p>{}</w:p>", link("site", "WWW.exemplo.gov.br")),
        format!("<w:p>{}</w:p>", link("mail", "ouvidoria@exemplo.gov.br")),
        format!("<w:p>{}</w:p>", link("falso", "exemplo.gov.br")),
        format!("<w:p>{}</w:p>", link("inverte", "nota")),
        format!("<w:p>{}</w:p>", link("site", "")),
        r#"<w:p><w:hyperlink w:anchor="clausula"><w:r><w:t>cláusula 2</w:t></w:r></w:hyperlink></w:p>"#.to_owned(),
        format!("<w:p>{}</w:p>", link("longo", "longo")),
    ]
    .concat();
    let preview = preview(&docx(&body, &rels, &[])?)?;
    let shown = lines(&preview.blocks);
    assert_eq!(
        shown[..7],
        [
            "Veja o edital <https://www.exemplo.gov.br/>.",
            "WWW.exemplo.gov.br",
            "ouvidoria@exemplo.gov.br",
            "exemplo.gov.br <http://exemplo.gov.br.ataque.invalido>",
            "nota <https://a.invalido/fdp>",
            "",
            "cláusula 2",
        ]
    );
    assert!(shown[7].ends_with("aaa…>") && shown[7].len() < 230, "{}", shown[7]);
    Ok(())
}

#[test]
fn alternate_content_takes_the_branch_that_can_be_read() -> TestResult {
    let text = |text: &str| format!("<w:t>{text}</w:t>");
    let run = |choice: &str, requires: &str, fallback: &str| {
        format!(
            r#"<w:r><mc:AlternateContent><mc:Choice Requires="{requires}">{choice}</mc:Choice><mc:Fallback>{fallback}</mc:Fallback></mc:AlternateContent></w:r>"#
        )
    };
    let preview = one_paragraph(
        &[
            run(&text("novo"), "wps", &text("antigo")),
            run(&text("vocabulário alheio"), "futuro", &text(", substituto")),
            run("<w:drawing/>", "wps", &text(", só o substituto tem texto")),
        ]
        .concat(),
    )?;
    assert_eq!(lines(&preview.blocks), ["novo, substituto, só o substituto tem texto"]);
    Ok(())
}

#[test]
fn revisions_show_what_was_inserted_and_what_was_deleted() -> TestResult {
    let preview = one_paragraph(
        "<w:r><w:t>O prazo é de </w:t></w:r>
        <w:del><w:r><w:delText>30</w:delText></w:r></w:del><w:ins><w:r><w:t>60</w:t></w:r></w:ins>
        <w:r><w:t> dias</w:t></w:r><w:moveFrom><w:r><w:t> daqui</w:t></w:r></w:moveFrom><w:moveTo><w:r><w:t> para cá</w:t></w:r></w:moveTo>",
    )?;
    assert_eq!(
        lines(&preview.blocks),
        ["O prazo é de -{30}+{60} dias-{ daqui}+{ para cá}"]
    );
    assert!(preview.notes.tracked_changes);
    Ok(())
}

#[test]
fn revised_rows_and_cells_are_marked() -> TestResult {
    let row = |props: &str, cell: &str, text: &str| {
        format!(
            "<w:tr><w:trPr>{props}</w:trPr><w:tc><w:tcPr>{cell}</w:tcPr>{}</w:tc></w:tr>",
            word_paragraph("", text)
        )
    };
    let body = format!(
        "<w:tbl>{}{}{}</w:tbl>",
        row("<w:ins/>", "", "nova"),
        row("<w:del/>", "", "velha"),
        row("", "<w:cellDel/>", "célula")
    );
    let preview = preview(&docx(&body, "", &[])?)?;
    assert_eq!(lines(&preview.blocks), ["|+{nova}|", "|-{velha}|", "|-{célula}|"]);
    assert!(preview.notes.tracked_changes);
    Ok(())
}

#[test]
fn special_characters_keep_their_meaning() -> TestResult {
    let preview = one_paragraph(
        r#"<w:r><w:t>Lei</w:t><w:noBreakHyphen/><w:t>quadro no</w:t><w:softHyphen/><w:t>vo</w:t><w:ptab/><w:t>fim</w:t><w:cr/></w:r>
        <w:r><w:sym w:font="Wingdings" w:char="F0FE"/><w:t> sim </w:t><w:sym w:font="Wingdings" w:char="F0A8"/><w:t> não</w:t></w:r>
        <w:r><w:rPr><w:rFonts w:ascii="Wingdings"/></w:rPr><w:t>&#xF0FE;</w:t></w:r>
        <w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:t>2</w:t></w:r>
        <w:r><w:sym w:font="Fonte da Casa" w:char="F041"/></w:r>
        <w:r><w:ruby><w:rt><w:r><w:t>leitura</w:t></w:r></w:rt><w:rubyBase><w:r><w:t>base</w:t></w:r></w:rubyBase></w:ruby></w:r>"#,
    )?;
    assert_eq!(
        lines(&preview.blocks),
        ["Lei\u{2011}quadro novo\tfim\n☑ sim ☐ não☑^{2}[Symbol]base (leitura)"],
        "o hífen que não quebra é texto; o opcional só aparece na quebra de linha"
    );
    assert_eq!(omitted(&preview), [(Omission::Symbol, 1)]);
    Ok(())
}

fn field(code: &str, result: &str) -> String {
    let result = if result.is_empty() {
        String::new()
    } else {
        format!(r#"<w:r><w:fldChar w:fldCharType="separate"/></w:r>{result}"#)
    };
    format!(
        r#"<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>{code}</w:instrText></w:r>{result}<w:r><w:fldChar w:fldCharType="end"/></w:r>"#
    )
}

#[test]
fn fields_show_the_saved_result_and_never_their_code() -> TestResult {
    let run = |text: &str| format!(r#"<w:r><w:t xml:space="preserve">{text}</w:t></w:r>"#);
    let nested = field(
        &format!(
            "IF </w:instrText></w:r>{}{}<w:r><w:instrText>",
            field("REF valor", &run("R$ 5")),
            run("código")
        ),
        &run("cinco reais"),
    );
    let preview = one_paragraph(
        &[
            run("cláusula "),
            field("REF clausula \\r", &run("3.1")),
            run(", "),
            nested,
            run(", "),
            r#"<w:fldSimple w:instr="AUTHOR"><w:r><w:t>Maria</w:t></w:r></w:fldSimple>"#.to_owned(),
            field("XE \"termo\"", ""),
        ]
        .concat(),
    )?;
    assert_eq!(lines(&preview.blocks), ["cláusula 3.1, cinco reais, Maria"]);
    assert_eq!(omitted(&preview), []);
    Ok(())
}

#[test]
fn a_field_without_a_saved_result_leaves_a_mark() -> TestResult {
    let preview = one_paragraph(
        &[
            field("DATE", ""),
            field("AUTONUM", ""),
            field("EQ \\f(1;2)", ""),
            field("SYMBOL 254 \\f Wingdings", ""),
            field("MACROBUTTON NoMacro [nome]", ""),
            r#"<w:fldSimple w:instr="NUMPAGES"/>"#.to_owned(),
        ]
        .concat(),
    )?;
    assert_eq!(lines(&preview.blocks), ["[Field][Number][Equation]☑[nome][páginas]"]);
    assert_eq!(
        omitted(&preview),
        [(Omission::Number, 1), (Omission::Equation, 1), (Omission::Field, 1)]
    );
    Ok(())
}

#[test]
fn an_unclosed_field_does_not_swallow_the_text() -> TestResult {
    let preview = one_paragraph(
        r#"<w:r><w:fldChar w:fldCharType="end"/><w:fldChar w:fldCharType="begin"/><w:instrText>PAGE</w:instrText><w:t>o texto continua</w:t></w:r>"#,
    )?;
    assert_eq!(lines(&preview.blocks), ["o texto continua"]);
    Ok(())
}

#[test]
fn legacy_form_fields_show_their_value() -> TestResult {
    let form = |data: &str, code: &str| {
        format!(
            r#"<w:r><w:fldChar w:fldCharType="begin"><w:ffData>{data}</w:ffData></w:fldChar></w:r><w:r><w:instrText>{code}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>"#
        )
    };
    let preview = one_paragraph(
        &[
            form(r#"<w:checkBox><w:default w:val="0"/><w:checked/></w:checkBox>"#, "FORMCHECKBOX"),
            form(r#"<w:checkBox><w:default w:val="0"/></w:checkBox>"#, "FORMCHECKBOX"),
            form(
                r#"<w:ddList><w:result w:val="1"/><w:listEntry w:val="Pregão"/><w:listEntry w:val="Dispensa"/></w:ddList>"#,
                "FORMDROPDOWN",
            ),
        ]
        .concat(),
    )?;
    assert_eq!(lines(&preview.blocks), ["☒☐Dispensa"]);
    Ok(())
}

#[test]
fn hidden_text_is_not_shown_but_is_reported() -> TestResult {
    let preview = one_paragraph("<w:r><w:t>visível</w:t></w:r><w:r><w:rPr><w:vanish/></w:rPr><w:t>oculto</w:t></w:r>")?;
    assert_eq!(lines(&preview.blocks), ["visível"]);
    assert_eq!(omitted(&preview), [(Omission::HiddenText, 1)]);
    Ok(())
}

#[test]
fn what_cannot_be_drawn_leaves_a_mark_in_its_place() -> TestResult {
    let body = r#"
        <w:p><w:r><w:t>a</w:t></w:r><m:oMath><m:r><m:t>x+1</m:t></m:r></m:oMath><w:r><w:object><o:OLEObject/></w:object></w:r><w:r><w:commentReference w:id="0"/></w:r></w:p>
        <w:altChunk r:id="rId5"/>
        <m:oMathPara><m:oMath/></m:oMathPara>"#;
    let preview = preview(&docx(body, "", &[])?)?;
    assert_eq!(
        lines(&preview.blocks),
        ["a[Equation][Object]", "[Import]", "[Equation]"]
    );
    assert_eq!(
        omitted(&preview),
        [
            (Omission::Object, 1),
            (Omission::Equation, 2),
            (Omission::Import, 1),
            (Omission::Comment, 1)
        ]
    );
    Ok(())
}

#[test]
fn notes_are_numbered_and_read_after_the_text() -> TestResult {
    let call = |kind: &str, id: u8| format!(r#"<w:r><w:{kind}Reference w:id="{id}"/></w:r>"#);
    let body = format!(
        r#"<w:p><w:r><w:t>a</w:t></w:r>{}{}{}</w:p><w:p>{}{}<w:r><w:footnoteReference w:id="4" w:customMarkFollows="1"/><w:t>*</w:t></w:r>{}</w:p>"#,
        call("footnote", 2),
        call("endnote", 1),
        call("footnote", 3),
        call("footnote", 2),
        call("endnote", 1),
        call("footnote", 9),
    );
    let note = |kind: &str, id: i8, text: &str| {
        format!(r#"<w:{kind} w:id="{id}"><w:p><w:r><w:{kind}Ref/><w:t>{text}</w:t></w:r></w:p></w:{kind}>"#)
    };
    let footnotes = [
        note("footnote", -1, "separador"),
        note("footnote", 2, "nota dois"),
        note("footnote", 3, "nota três"),
        note("footnote", 4, "nota com símbolo"),
    ]
    .concat();
    let endnotes = note("endnote", 1, "nota de fim");
    let parts = [
        ("footnotes", "footnotes", footnotes.as_str()),
        ("endnotes", "endnotes", endnotes.as_str()),
    ];
    let preview = preview(&docx_with(&body, &parts)?)?;

    assert_eq!(
        lines(&preview.blocks),
        ["a[nota 0][nota 1][nota 2]", "[nota 0][nota 1][nota 3][nota 4]"]
    );
    assert_eq!(
        notes(&preview.footnotes),
        [
            "1: nota dois",
            "i: nota de fim",
            "2: nota três",
            "*: nota com símbolo",
            "3: "
        ],
        "a numeração segue o texto, e não o código da nota"
    );
    assert_eq!(preview.footnotes[1].kind, FootnoteKind::Endnote);
    assert_eq!(omitted(&preview), [(Omission::NoteText, 1)], "a nota 9 não existe");
    Ok(())
}

#[test]
fn note_numbering_follows_the_section_settings() -> TestResult {
    let call = r#"<w:r><w:footnoteReference w:id="1"/></w:r><w:r><w:footnoteReference w:id="2"/></w:r>"#;
    let next = r#"<w:r><w:footnoteReference w:id="3"/></w:r>"#;
    let labels = |properties: &str| -> Result<Vec<Option<String>>, Box<dyn std::error::Error>> {
        let section = format!("<w:sectPr>{properties}</w:sectPr>");
        let body = format!("<w:p><w:pPr>{section}</w:pPr>{call}</w:p><w:p>{next}</w:p>{section}");
        let preview = preview(&docx(&body, "", &[])?)?;
        Ok(preview.footnotes.into_iter().map(|note| note.label).collect())
    };
    let some = |labels: [&str; 3]| labels.map(|label| Some(label.to_owned()));
    let by_section = r#"<w:footnotePr><w:numFmt w:val="lowerLetter"/><w:numRestart w:val="eachSect"/></w:footnotePr>"#;
    assert_eq!(labels(by_section)?, some(["a", "b", "a"]));
    assert_eq!(labels("")?, some(["1", "2", "3"]));
    let by_page = r#"<w:footnotePr><w:numRestart w:val="eachPage"/></w:footnotePr>"#;
    assert_eq!(
        labels(by_page)?,
        [Some("1".to_owned()), None, None],
        "o recomeço a cada página depende da paginação, que a prévia não tem"
    );
    Ok(())
}

#[test]
fn headers_and_footers_that_some_page_uses_are_shown_once() -> TestResult {
    let reference = |place: &str, kind: &str, id: &str| format!(r#"<w:{place}Reference w:type="{kind}" r:id="{id}"/>"#);
    let body = format!(
        "{}{}<w:sectPr>{}{}</w:sectPr>",
        word_paragraph(
            &format!(
                "<w:sectPr>{}{}{}<w:titlePg/></w:sectPr>",
                reference("header", "default", "header1"),
                reference("header", "first", "header2"),
                reference("header", "even", "header3"),
            ),
            "seção um"
        ),
        word_paragraph("", "seção dois"),
        reference("header", "default", "header4"),
        reference("footer", "default", "footer1"),
    );
    let processo = word_paragraph("", "Processo 0001");
    let footer = format!(
        "<w:p><w:r><w:t>Página </w:t></w:r>{}<w:r><w:t> de </w:t></w:r>{}</w:p>",
        field("PAGE", "<w:r><w:t>7</w:t></w:r>"),
        r#"<w:fldSimple w:instr="NUMPAGES"><w:r><w:t>9</w:t></w:r></w:fldSimple>"#
    );
    let capa = word_paragraph("", "Capa");
    let par = word_paragraph("", "Página par");
    let parts = [
        ("header1", "hdr", processo.as_str()),
        ("header2", "hdr", capa.as_str()),
        ("header3", "hdr", par.as_str()),
        ("header4", "hdr", processo.as_str()),
        ("footer1", "ftr", footer.as_str()),
    ];
    let shown = preview(&docx_with(&body, &parts)?)?;

    let headers: Vec<(PageScope, Vec<String>)> = shown
        .headers
        .iter()
        .map(|region| (region.scope, lines(&region.blocks)))
        .collect();
    assert_eq!(
        headers,
        [
            (PageScope::First, vec!["Capa".to_owned()]),
            (PageScope::All, vec!["Processo 0001".to_owned()]),
        ],
        "o das pares está desligado, e o da segunda seção repete o da primeira"
    );
    assert_eq!(
        lines(&shown.footers[0].blocks),
        ["Página [página] de [páginas]"],
        "o número salvo é o de uma página só"
    );

    let mut with_even = parts.to_vec();
    with_even.push(("settings", "settings", "<w:evenAndOddHeaders/>"));
    let shown = preview(&docx_with(&body, &with_even)?)?;
    assert_eq!(
        shown.headers.len(),
        3,
        "com pares e ímpares diferentes, o das pares aparece"
    );
    Ok(())
}

#[test]
fn tables_resolve_horizontal_and_vertical_merges() -> TestResult {
    let cell = |props: &str, text: &str| {
        format!("<w:tc><w:tcPr>{props}</w:tcPr><w:p><w:r><w:t>{text}</w:t></w:r></w:p></w:tc>")
    };
    let body = format!(
        "<w:tbl><w:tr>{}{}</w:tr><w:tr>{}{}{}</w:tr></w:tbl>",
        cell(r#"<w:gridSpan w:val="2"/>"#, "título"),
        cell(r#"<w:vMerge w:val="restart"/>"#, "lado"),
        cell("", "a"),
        cell("", "b"),
        cell("<w:vMerge/>", ""),
    );
    let preview = preview(&docx(&body, "", &[])?)?;

    let [Block::Table(table)] = preview.blocks.as_slice() else {
        return Err("esperava uma tabela".into());
    };
    let first = &table.rows[0].cells;
    assert_eq!(first[0].col_span, 2);
    assert_eq!(first[1].row_span, 2, "a mescla vertical ocupa as duas linhas");
    assert_eq!(table.rows[1].cells.len(), 2, "a continuação da mescla some");
    Ok(())
}

#[test]
fn tables_keep_nested_content_and_report_what_the_editor_hides() -> TestResult {
    let cell = |props: &str, content: &str| format!("<w:tc><w:tcPr>{props}</w:tcPr>{content}</w:tc>");
    let nested = format!(
        "<w:tbl><w:tr>{}</w:tr></w:tbl>",
        cell("", &word_paragraph("", "de dentro"))
    );
    let body = format!(
        r#"<w:tbl>
            <w:tr><w:trPr><w:gridBefore w:val="1"/></w:trPr>{}{}</w:tr>
            <w:tr>{}{}</w:tr>
            <w:tr><w:trPr><w:hidden/></w:trPr>{}</w:tr>
        </w:tbl>"#,
        cell(r#"<w:vMerge w:val="restart"/>"#, &word_paragraph("", "recuada")),
        cell("", &format!("{}{nested}", word_paragraph("", "de fora"))),
        cell("", &word_paragraph("", "a")),
        cell("<w:vMerge/>", &word_paragraph("", "coberta")),
        cell("", &word_paragraph("", "linha oculta")),
    );
    let preview = preview(&docx(&body, "", &[])?)?;
    assert_eq!(lines(&preview.blocks), ["||recuada|de fora / |de dentro||", "|a|"]);
    let [Block::Table(table)] = preview.blocks.as_slice() else {
        return Err("esperava uma tabela".into());
    };
    assert_eq!(
        table.rows[0].cells[1].row_span, 2,
        "a mescla acha a coluna mesmo com a linha recuada"
    );
    assert_eq!(
        omitted(&preview),
        [(Omission::HiddenText, 2)],
        "a célula coberta e a linha oculta"
    );
    Ok(())
}

#[test]
fn images_are_sniffed_and_external_ones_never_fetched() -> TestResult {
    let blip = |attr: &str| {
        format!(
            "<w:r><w:drawing><wp:inline><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip {attr}/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>"
        )
    };
    let body = format!(
        r#"<w:p>{}{}{}{}{}<w:r><w:pict><v:shape><v:imagedata r:id="rIdVml"/></v:shape></w:pict></w:r><w:r><w:drawing><wp:inline/></w:drawing></w:r></w:p>"#,
        blip(r#"r:embed="rIdPng""#),
        blip(r#"r:embed="rIdPng""#),
        blip(r#"r:embed="rIdFake""#),
        blip(r#"r:embed="rIdFar""#),
        blip(r#"r:link="rIdFar""#),
    );
    let rels = format!(
        r#"<Relationship Id="rIdPng" Type="{REL}/image" Target="media/logo.png"/>
           <Relationship Id="rIdFake" Type="{REL}/image" Target="../word/media/fake.png"/>
           <Relationship Id="rIdVml" Type="{REL}/image" Target="/word/media/logo.png"/>
           <Relationship Id="rIdFar" Type="{REL}/image" Target="https://exemplo.invalido/x.png" TargetMode="External"/>"#
    );
    let preview = preview(&docx(
        &body,
        &rels,
        &[
            ("word/media/logo.png", PNG),
            ("word/media/fake.png", b"MZ\x90\x00 nada de imagem"),
        ],
    )?)?;

    assert_eq!(
        preview.images.len(),
        1,
        "a mesma parte citada três vezes é uma imagem só"
    );
    assert_eq!(preview.images[0].kind, ImageType::Png);
    assert_eq!(
        lines(&preview.blocks),
        ["[imagem 0][imagem 0][Image][Image][Image][imagem 0][Drawing]"],
        "o falso PNG e as duas citações externas ficam de fora, com a marca no lugar"
    );
    assert_eq!(omitted(&preview), [(Omission::Image, 3), (Omission::Drawing, 1)]);
    Ok(())
}

#[test]
fn a_damaged_style_part_is_reported() -> TestResult {
    let bytes = docx(
        &word_paragraph(r#"<w:pStyle w:val="Titulo"/>"#, "texto"),
        &format!(r#"<Relationship Id="s" Type="{REL}/styles" Target="styles.xml"/>"#),
        &[("word/styles.xml", b"<w:styles")],
    )?;
    let preview = preview(&bytes)?;
    assert_eq!(lines(&preview.blocks), ["texto"]);
    assert_eq!(omitted(&preview), [(Omission::Styles, 1)]);
    Ok(())
}
