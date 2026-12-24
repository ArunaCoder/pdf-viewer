//! A numeração do `.odt`, conferida com a que o `LibreOffice` mostra.

use std::error::Error;

use super::{TestResult, lines, odt, odt_styles, omitted, preview};
use crate::{Omission, Preview};

fn level(index: u8, format: &str, suffix: &str, more: &str) -> String {
    format!(
        r#"<text:list-level-style-number text:level="{index}" style:num-format="{format}" style:num-suffix="{suffix}" {more}/>"#
    )
}

/// O estilo de lista `L` numera `1.`, `1.1.`, `1.1.1.`; o `M`, `a)`, `a.a)`.
fn styles() -> String {
    let list = |name: &str, levels: &[String]| {
        format!(
            r#"<text:list-style style:name="{name}">{}</text:list-style>"#,
            levels.concat()
        )
    };
    let shows = |count: u8| format!(r#"text:display-levels="{count}""#);
    [
        list(
            "L",
            &[
                level(1, "1", ".", ""),
                level(2, "1", ".", &shows(2)),
                level(3, "1", ".", &shows(3)),
            ],
        ),
        list("M", &[level(1, "a", ")", ""), level(2, "a", ")", &shows(2))]),
    ]
    .concat()
}

fn item(content: &str) -> String {
    format!("<text:list-item>{content}</text:list-item>")
}

fn text(text: &str) -> String {
    format!("<text:p>{text}</text:p>")
}

fn list(more: &str, items: &[String]) -> String {
    format!("<text:list {more}>{}</text:list>", items.concat())
}

const L: &str = r#"text:style-name="L""#;
const CONTINUES: &str = r#"text:style-name="L" text:continue-numbering="true""#;

fn read(automatic: &str, common: &str, body: &str) -> Result<Preview, Box<dyn Error>> {
    let styles = odt_styles(common, "");
    Ok(preview(&odt(automatic, body, &[("styles.xml", styles.as_bytes())])?)?)
}

fn numbered(body: &str) -> Result<Vec<String>, Box<dyn Error>> {
    Ok(lines(&read(&styles(), "", body)?.blocks))
}

#[test]
fn lists_number_by_their_style() -> TestResult {
    let bullets = r#"<text:list-style style:name="B"><text:list-level-style-bullet text:level="1" text:bullet-char="&#xE00C;"/></text:list-style>"#;
    let nested = list("", &[item(&text("um-a")), item(&text("um-b"))]);
    let body = [
        list(
            L,
            &[
                item(&format!("{}{nested}{}", text("um"), text("outro parágrafo"))),
                item(&text("dois")),
            ],
        ),
        list(L, &[item(&text("de novo"))]),
        list(CONTINUES, &[item(&text("continua"))]),
        list(r#"text:style-name="B""#, &[item(&text("ponto"))]),
    ]
    .concat();
    let preview = read(&[&styles(), bullets].concat(), "", &body)?;
    assert_eq!(
        lines(&preview.blocks),
        [
            "1.→um",
            "1.1.→um-a",
            "1.2.→um-b",
            "outro parágrafo",
            "2.→dois",
            "1.→de novo",
            "2.→continua",
            "•→ponto"
        ],
        "lista nova recomeça; o glifo de uso privado vira o marcador comum"
    );
    Ok(())
}

#[test]
fn a_list_continues_the_one_it_cites() -> TestResult {
    let one = |more: &str, content: &str| list(more, &[item(&text(content))]);
    let body = [
        one(r#"text:style-name="L" xml:id="x""#, "a"),
        one(r#"text:style-name="M""#, "outra"),
        one(r#"text:style-name="L" text:continue-list="x""#, "b"),
        one(
            r#"text:style-name="M" text:continue-list="x""#,
            "mesma lista, outro estilo",
        ),
        one(r#"text:style-name="L" text:continue-list="nenhuma""#, "citação perdida"),
        one(
            r#"text:style-name="M" text:continue-numbering="true""#,
            "a anterior é de outro estilo",
        ),
    ]
    .concat();
    assert_eq!(
        numbered(&body)?,
        [
            "1.→a",
            "a)→outra",
            "2.→b",
            "c)→mesma lista, outro estilo",
            "1.→citação perdida",
            "a)→a anterior é de outro estilo"
        ]
    );
    Ok(())
}

#[test]
fn a_list_resumed_at_a_deep_level_keeps_the_count() -> TestResult {
    let deep = |content: &str| item(&list("", &[item(&text(content))]));
    let body = [
        list(L, &[item(&[text("um"), list("", &[item(&text("um-um"))])].concat())]),
        text("no meio"),
        list(CONTINUES, &[deep("um-dois"), item(&text("dois"))]),
    ]
    .concat();
    assert_eq!(
        numbered(&body)?,
        ["1.→um", "1.1.→um-um", "no meio", "1.2.→um-dois", "2.→dois"]
    );

    let doubtful = list(
        L,
        &[item(&text("um")), deep("só a lista de dentro"), item(&text("dois"))],
    );
    assert_eq!(
        numbered(&doubtful)?,
        ["1.→um", "? só a lista de dentro", "? dois"],
        "o item sem texto conta para a norma, e não para o editor"
    );
    Ok(())
}

#[test]
fn items_can_set_their_number_style_and_header() -> TestResult {
    let body = list(
        L,
        &[
            format!("<text:list-header>{}</text:list-header>", text("cabeçalho")),
            item(&text("a")),
            format!(r#"<text:list-item text:start-value="7">{}</text:list-item>"#, text("b")),
            format!(
                r#"<text:list-item text:style-override="M">{}</text:list-item>"#,
                text("c")
            ),
            item(""),
            item(&text("d")),
        ],
    );
    assert_eq!(numbered(&body)?, ["cabeçalho", "1.→a", "7.→b", "h)→c", "? d"]);
    Ok(())
}

#[test]
fn level_patterns_and_letters_follow_the_editor() -> TestResult {
    let automatic = [
        r#"<text:list-style style:name="P">"#,
        &level(1, "I", "", r#"loext:num-list-format="Art. %1%&#186;""#),
        &level(2, "1", "", r#"loext:num-list-format="%1%.%2% -""#),
        &level(
            3,
            "1",
            "",
            r#"loext:num-list-format="%1%.%2%.%3%" loext:is-legal="true""#,
        ),
        r#"</text:list-style><text:list-style style:name="Z">"#,
        &level(1, "a", "", r#"text:start-value="27""#),
        r#"</text:list-style><text:list-style style:name="ZZ">"#,
        &level(1, "a", "", r#"text:start-value="28" style:num-letter-sync="true""#),
        r#"</text:list-style><text:list-style style:name="C" text:consecutive-numbering="true">"#,
        &level(1, "1", "", ""),
        &level(2, "1", "", ""),
        "</text:list-style>",
    ]
    .concat();
    let nested = |inner: &str| list("", &[item(&[text("n"), inner.to_owned()].concat())]);
    let body = [
        list(
            r#"text:style-name="P""#,
            &[item(&[text("a"), nested(&nested(""))].concat())],
        ),
        list(r#"text:style-name="Z""#, &[item(&text("z")), item(&text("z"))]),
        list(r#"text:style-name="ZZ""#, &[item(&text("z"))]),
        list(
            r#"text:style-name="C""#,
            &[item(&[text("a"), nested("")].concat()), item(&text("b"))],
        ),
    ]
    .concat();
    assert_eq!(
        lines(&read(&automatic, "", &body)?.blocks),
        [
            "Art. Iº→a",
            "I.1 -→n",
            "1.1.1→n",
            "aa→z",
            "ab→z",
            "bb→z",
            "1→a",
            "2→n",
            "3→b"
        ]
    );
    Ok(())
}

#[test]
fn headings_are_numbered_by_the_outline() -> TestResult {
    let outline = [
        r#"<text:outline-style style:name="Outline">"#,
        r#"<text:outline-level-style text:level="1" style:num-format="1" style:num-suffix="."/>"#,
        r#"<text:outline-level-style text:level="2" style:num-format="1" style:num-suffix="." text:display-levels="2"/>"#,
        r#"</text:outline-style><style:style style:name="Fora" style:family="paragraph" style:list-style-name=""/>"#,
    ]
    .concat();
    let heading =
        |level: u8, more: &str, text: &str| format!(r#"<text:h text:outline-level="{level}" {more}>{text}</text:h>"#);
    let body = [
        heading(1, "", "Objeto"),
        heading(2, "", "Prazo"),
        heading(2, "", "Valor"),
        heading(3, "", "sem número neste nível"),
        heading(1, r#"text:style-name="Fora""#, "fora"),
        heading(1, r#"text:is-list-header="true""#, "cabeçalho"),
        heading(1, "", "Foro"),
        heading(1, r#"text:restart-numbering="true" text:start-value="5""#, "recomeço"),
        list(L, &[item(&heading(1, "", "título numa lista"))]),
        heading(2, "", "fim"),
    ]
    .concat();
    let preview = read(&styles(), &outline, &body)?;
    assert_eq!(
        lines(&preview.blocks),
        [
            "# 1.→Objeto",
            "## 1.1.→Prazo",
            "## 1.2.→Valor",
            "### ? sem número neste nível",
            "# fora",
            "# cabeçalho",
            "# 2.→Foro",
            "# 5.→recomeço",
            "# 1.→título numa lista",
            "## 5.1.→fim"
        ]
    );
    Ok(())
}

#[test]
fn a_saved_number_settles_what_the_count_cannot() -> TestResult {
    let numbered_item = |number: &str| {
        list(
            L,
            &[format!(
                "<text:list-item><text:number>{number}</text:number>{}</text:list-item>",
                text("a")
            )],
        )
    };
    assert_eq!(numbered(&numbered_item("1."))?, ["1.→a"]);
    assert_eq!(
        numbered(&numbered_item("4."))?,
        ["? a"],
        "um dos dois está errado, e não dá para saber qual"
    );
    let unknown_level = list(L, &[item(&["<text:list><text:list-item><text:list><text:list-item><text:list><text:list-item><text:p><text:number>1.1.1.1.</text:number>a</text:p></text:list-item></text:list></text:list-item></text:list></text:list-item></text:list>"].concat())]);
    assert_eq!(numbered(&unknown_level)?, ["1.1.1.1.→a"]);
    Ok(())
}

#[test]
fn what_the_format_leaves_open_has_no_number() -> TestResult {
    let hidden = r#"<text:section text:name="s" text:display="none"><text:list text:style-name="L"><text:list-item><text:p>oculto</text:p></text:list-item></text:list></text:section>"#;
    let body = [
        list(L, &[item(&text("a"))]),
        hidden.to_owned(),
        list(CONTINUES, &[item(&text("b"))]),
        format!(
            r#"<text:numbered-paragraph text:style-name="L">{}</text:numbered-paragraph>"#,
            text("c")
        ),
    ]
    .concat();
    let preview = read(&styles(), "", &body)?;
    assert_eq!(lines(&preview.blocks), ["1.→a", "? b", "? c"]);
    assert_eq!(omitted(&preview), [(Omission::Number, 2), (Omission::HiddenText, 1)]);
    Ok(())
}

#[test]
fn boxes_do_not_disturb_the_lists_around_them() -> TestResult {
    let boxed = format!(
        "<text:p>âncora<draw:frame><draw:text-box>{}</draw:text-box></draw:frame></text:p>",
        list(L, &[item(&text("x")), item(&text("y"))])
    );
    let body = [
        list(L, &[item(&text("a"))]),
        boxed,
        list(CONTINUES, &[item(&text("b"))]),
    ]
    .concat();
    assert_eq!(numbered(&body)?, ["1.→a", "âncora", "[1.→x / 2.→y]", "2.→b"]);
    Ok(())
}
