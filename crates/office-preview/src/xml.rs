//! A leitura do XML das partes e os atalhos de travessia.
//!
//! Elemento e atributo são comparados pelo nome **local**, sem o namespace: o `.docx` tem
//! dois namespaces para o mesmo vocabulário (o transicional e o estrito, ECMA-376 parte 1
//! §A e parte 4), e nenhum dos dois formatos usa o mesmo nome local para coisas que a
//! travessia confundiria.

use roxmltree::{Document, Node, ParsingOptions};

use crate::{Limits, PreviewError};

/// A árvore do XML `text`, da parte `part`.
pub fn parse<'i>(text: &'i str, part: &str, limits: &Limits) -> Result<Document<'i>, PreviewError> {
    Shape::default().measure(text, limits)?;
    let options = ParsingOptions {
        allow_dtd: false,
        nodes_limit: limits.max_xml_nodes,
        ..ParsingOptions::default()
    };
    Document::parse_with_options(text, options).map_err(|source| match source {
        roxmltree::Error::NodesLimitReached => too_large("the number of XML nodes in a part", limits.max_xml_nodes),
        source => PreviewError::Xml {
            part: part.to_owned(),
            source,
        },
    })
}

/// Se o nó é o elemento de nome local `local`.
pub fn is(node: Node<'_, '_>, local: &str) -> bool {
    node.is_element() && node.tag_name().name() == local
}

/// O valor do atributo de nome local `local`.
pub fn attr<'a>(node: Node<'a, '_>, local: &str) -> Option<&'a str> {
    node.attributes()
        .find(|attribute| attribute.name() == local)
        .map(|attribute| attribute.value())
}

/// O atributo `local` como número inteiro sem sinal.
pub fn number_attr(node: Node<'_, '_>, local: &str) -> Option<u32> {
    attr(node, local)?.trim().parse().ok()
}

/// O primeiro filho elemento de nome local `local`.
pub fn child<'a, 'i>(node: Node<'a, 'i>, local: &str) -> Option<Node<'a, 'i>> {
    node.children().find(|candidate| is(*candidate, local))
}

/// Os filhos que são elementos.
pub fn elements<'a, 'i>(node: Node<'a, 'i>) -> impl Iterator<Item = Node<'a, 'i>> {
    node.children().filter(Node::is_element)
}

/// O atributo `local` do filho `element` — o `w:val` de `<w:pStyle w:val="..."/>`.
pub fn child_attr<'a>(node: Node<'a, '_>, element: &str, local: &str) -> Option<&'a str> {
    child(node, element).and_then(|found| attr(found, local))
}

fn too_large(what: &'static str, limit: impl Into<u64>) -> PreviewError {
    PreviewError::TooLarge {
        what,
        limit: limit.into(),
    }
}

/// A forma do XML, medida antes de o leitor vê-lo.
///
/// O leitor desce um nível da pilha de chamadas por elemento, compara os atributos de um
/// elemento dois a dois e, em todo elemento que declara um namespace, copia os que já
/// valiam, comparando cada um com os anteriores: com milhares de níveis ele estouraria a pilha, e com milhares de atributos ou de
/// declarações o trabalho cresceria muito mais que o texto. Esta varredura, sem recursão,
/// vem antes dele. Ela só precisa não subestimar: o XML mal formado que ela aceita o leitor
/// recusa em seguida.
#[derive(Default)]
struct Shape {
    /// Quantos namespaces cada elemento aberto acrescentou aos do pai.
    open: Vec<usize>,
    namespaces: usize,
    attributes: usize,
    work: usize,
}

/// O que a varredura tira de uma marca de abertura.
#[derive(Debug, Default, PartialEq, Eq)]
struct Tag {
    attributes: usize,
    namespaces: usize,
    closed: bool,
}

impl Shape {
    fn measure(mut self, text: &str, limits: &Limits) -> Result<(), PreviewError> {
        let mut rest = text;
        while let Some(start) = rest.find('<') {
            rest = rest.get(start + 1..).unwrap_or_default();
            if let Some(after) = rest.strip_prefix("!--") {
                rest = skip_past(after, "-->");
            } else if let Some(after) = rest.strip_prefix("![CDATA[") {
                rest = skip_past(after, "]]>");
            } else if rest.starts_with(['?', '!']) {
                rest = skip_past(rest, ">");
            } else if rest.starts_with('/') {
                self.namespaces -= self.open.pop().unwrap_or(0);
                rest = skip_past(rest, ">");
            } else {
                let (tag, after) = read_tag(rest);
                self.enter(&tag, limits)?;
                rest = after;
            }
        }
        Ok(())
    }

    fn enter(&mut self, tag: &Tag, limits: &Limits) -> Result<(), PreviewError> {
        self.attributes = self.attributes.saturating_add(tag.attributes);
        self.work = self.work.saturating_add(tag.attributes.saturating_mul(tag.attributes));
        if tag.namespaces > 0 {
            let in_scope = self.namespaces + tag.namespaces;
            self.work = self.work.saturating_add(in_scope.saturating_mul(in_scope));
        }
        if u32::try_from(self.attributes).map_or(true, |count| count > limits.max_xml_nodes) {
            return Err(too_large(
                "the number of XML attributes in a part",
                limits.max_xml_nodes,
            ));
        }
        if self.work > limits.max_xml_work {
            let limit = u64::try_from(limits.max_xml_work).unwrap_or(u64::MAX);
            return Err(too_large("the XML attributes of the elements of a part", limit));
        }
        if !tag.closed {
            self.namespaces += tag.namespaces;
            self.open.push(tag.namespaces);
        }
        if self.open.len() > limits.max_xml_depth {
            let limit = u64::try_from(limits.max_xml_depth).unwrap_or(u64::MAX);
            return Err(too_large("the element nesting of a part", limit));
        }
        Ok(())
    }
}

/// O texto depois da primeira ocorrência de `end`; vazio se ela não vem.
fn skip_past<'t>(text: &'t str, end: &str) -> &'t str {
    text.find(end)
        .and_then(|position| text.get(position + end.len()..))
        .unwrap_or_default()
}

/// A marca de abertura que começa `text` e o texto depois dela. O `>` dentro de valor de
/// atributo entre aspas não fecha a marca.
fn read_tag(text: &str) -> (Tag, &str) {
    let mut tag = Tag::default();
    let mut rest = text;
    while let Some(position) = rest.find(['"', '\'', '>', '=']) {
        let before = rest.get(..position).unwrap_or_default();
        let found = rest.as_bytes().get(position).copied().unwrap_or(b'>');
        rest = rest.get(position + 1..).unwrap_or_default();
        match found {
            b'>' => {
                tag.closed = before.ends_with('/');
                return (tag, rest);
            }
            b'=' => {
                tag.attributes += 1;
                let name = before.trim_ascii_end().rsplit(|c: char| c.is_ascii_whitespace()).next();
                if name.is_some_and(|name| name.starts_with("xmlns")) {
                    tag.namespaces += 1;
                }
            }
            quote => rest = skip_past(rest, if quote == b'"' { "\"" } else { "'" }),
        }
    }
    tag.closed = true;
    (tag, "")
}

#[cfg(test)]
mod tests {
    use super::{Shape, Tag, read_tag};
    use crate::{Limits, PreviewError};

    fn measure(text: &str, limits: &Limits) -> Result<(), PreviewError> {
        Shape::default().measure(text, limits)
    }

    #[test]
    fn nesting_is_measured_without_recursion() {
        let within = |text: &str, max_xml_depth: usize| {
            let limits = Limits {
                max_xml_depth,
                ..Limits::default()
            };
            measure(text, &limits).is_ok()
        };
        assert!(within("<a><b/><c x='>'><d></d></c></a>", 3));
        assert!(!within("<a><b/><c x='>'><d></d></c></a>", 2), "a, c, d: três níveis");
        assert!(within("<a><!-- <b><c><d> --><![CDATA[<e><f>]]><?pi <g>?></a>", 1));
        assert!(!within(&"<a>".repeat(100_000), 256));
    }

    #[test]
    fn a_tag_reveals_its_attributes_and_namespaces() {
        let (tag, rest) = read_tag(r#"w:p xmlns:w = "a=b>c" w:rsidR='0"0'/>depois"#);
        assert_eq!(rest, "depois");
        assert_eq!(
            tag,
            Tag {
                attributes: 2,
                namespaces: 1,
                closed: true
            }
        );
    }

    #[test]
    fn the_work_of_attributes_and_namespaces_has_a_limit() {
        let limits = Limits {
            max_xml_work: 30_000,
            ..Limits::default()
        };
        let attributes = (0..200).map(|n| format!(" a{n}=''")).collect::<Vec<_>>().concat();
        assert!(measure("<a b='1' c='2'/>", &limits).is_ok());
        assert!(
            measure(&format!("<a{attributes}/>"), &limits).is_err(),
            "200 x 200 pares"
        );

        let declared = (0..60).map(|n| format!(" xmlns:n{n}='u'")).collect::<Vec<_>>().concat();
        let children = "<b xmlns:x='u'/>".repeat(20);
        assert!(
            measure(&format!("<a{declared}/>{children}"), &limits).is_ok(),
            "fora do elemento que os declarou, não há o que copiar"
        );
        assert!(measure(&format!("<a{declared}>{children}</a>"), &limits).is_err());
    }
}
