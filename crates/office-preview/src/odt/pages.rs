//! As páginas-mestras do `styles.xml`, de onde vêm os cabeçalhos e rodapés.

use std::collections::{HashMap, HashSet};
use std::rc::Rc;

use roxmltree::Node;

use crate::PageScope;
use crate::xml::{attr, child, elements, is};

/// A página-mestra do texto que não pede nenhuma.
const DEFAULT_MASTER: &str = "Standard";

/// Um cabeçalho ou um rodapé.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RegionKind {
    Header,
    Footer,
}

struct MasterPage<'d, 'i> {
    regions: Vec<(RegionKind, PageScope, Node<'d, 'i>)>,
    /// A que vem depois dela, na página seguinte.
    next: Option<&'d str>,
}

/// As páginas-mestras, por nome.
#[derive(Default)]
pub struct MasterPages<'d, 'i> {
    pages: HashMap<&'d str, MasterPage<'d, 'i>>,
    first: Option<&'d str>,
}

impl<'d, 'i> MasterPages<'d, 'i> {
    pub fn read(styles: Option<Node<'d, 'i>>) -> Self {
        let mut masters = Self::default();
        let Some(section) = styles.and_then(|styles| child(styles, "master-styles")) else {
            return masters;
        };
        for page in elements(section).filter(|node| is(*node, "master-page")) {
            let Some(name) = attr(page, "name") else {
                continue;
            };
            masters.first.get_or_insert(name);
            let regions = elements(page).filter_map(region).collect();
            let next = attr(page, "next-style-name");
            masters.pages.insert(name, MasterPage { regions, next });
        }
        masters
    }

    /// Os cabeçalhos ou rodapés das páginas usadas: as que o texto pede em `requested`, a
    /// padrão quando `uses_default`, e as que vêm depois delas.
    pub fn regions(
        &self,
        kind: RegionKind,
        uses_default: bool,
        requested: &[Rc<str>],
    ) -> Vec<(PageScope, Node<'d, 'i>)> {
        let default = match self.pages.contains_key(DEFAULT_MASTER) {
            true => Some(DEFAULT_MASTER),
            false => self.first,
        };
        let start = default
            .into_iter()
            .filter(|_| uses_default)
            .chain(requested.iter().map(Rc::as_ref));
        let mut seen = HashSet::new();
        let mut regions = Vec::new();
        for name in start {
            let mut current = Some(name);
            while let Some((name, page)) = current.and_then(|name| Some((name, self.pages.get(name)?)))
                && seen.insert(name)
            {
                let own = page.regions.iter().filter(|(own, ..)| *own == kind);
                regions.extend(own.map(|(_, scope, node)| (*scope, *node)));
                current = page.next;
            }
        }
        regions
    }
}

fn region<'d, 'i>(node: Node<'d, 'i>) -> Option<(RegionKind, PageScope, Node<'d, 'i>)> {
    let (kind, scope) = match node.tag_name().name() {
        "header" => (RegionKind::Header, PageScope::All),
        "header-first" => (RegionKind::Header, PageScope::First),
        "header-left" => (RegionKind::Header, PageScope::Even),
        "footer" => (RegionKind::Footer, PageScope::All),
        "footer-first" => (RegionKind::Footer, PageScope::First),
        "footer-left" => (RegionKind::Footer, PageScope::Even),
        _ => return None,
    };
    (attr(node, "display") != Some("false")).then_some((kind, scope, node))
}
