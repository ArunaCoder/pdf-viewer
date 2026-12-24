//! O pacote OPC: a parte principal, o tipo de cada parte e as relações entre elas.

use std::collections::HashMap;

use crate::archive::{Archive, parent_dir, resolve_path};
use crate::xml::{attr, elements, is, parse};
use crate::{Limits, PreviewError};

/// A parte principal, pela relação `officeDocument` da raiz do pacote.
pub fn main_part(archive: &mut Archive<'_>, limits: &Limits) -> Result<Option<String>, PreviewError> {
    let root = Relationships::read_file(archive, "_rels/.rels", "", limits)?;
    Ok(root.target_of("officeDocument").map(str::to_owned))
}

/// O tipo de conteúdo que o pacote declara para `part`: o `Override` dela ou, sem ele, o
/// `Default` da extensão.
pub fn content_type(archive: &mut Archive<'_>, part: &str, limits: &Limits) -> Result<Option<String>, PreviewError> {
    let Some(text) = archive.read_text("[Content_Types].xml")? else {
        return Ok(None);
    };
    let document = parse(&text, "[Content_Types].xml", limits)?;
    let root = document.root_element();
    let wanted = format!("/{part}");
    let declared = elements(root)
        .filter(|node| is(*node, "Override"))
        .find(|node| attr(*node, "PartName").is_some_and(|name| name.eq_ignore_ascii_case(&wanted)))
        .or_else(|| {
            let (_, extension) = part.rsplit_once('.')?;
            elements(root)
                .filter(|node| is(*node, "Default"))
                .find(|node| attr(*node, "Extension").is_some_and(|ext| ext.eq_ignore_ascii_case(extension)))
        });
    Ok(declared.and_then(|node| attr(node, "ContentType")).map(str::to_owned))
}

/// As relações de uma parte.
#[derive(Default)]
pub struct Relationships {
    /// O alvo de cada relação interna, pelo `r:id`: o caminho da parte dentro do ZIP. A
    /// relação externa não entra, porque nada de fora do arquivo é buscado.
    by_id: HashMap<String, String>,
    /// O endereço de cada link para fora do documento, que só se mostra.
    links: HashMap<String, String>,
    /// O alvo da primeira relação interna de cada tipo, pelo último segmento da URI dele
    /// (`image`, `styles`).
    by_kind: HashMap<String, String>,
}

impl Relationships {
    /// As relações de `part`, do arquivo `pasta/_rels/nome.rels` ao lado dela.
    pub fn read(archive: &mut Archive<'_>, part: &str, limits: &Limits) -> Result<Self, PreviewError> {
        let dir = parent_dir(part);
        let file = part.rsplit('/').next().unwrap_or(part);
        let path = if dir.is_empty() {
            format!("_rels/{file}.rels")
        } else {
            format!("{dir}/_rels/{file}.rels")
        };
        Self::read_file(archive, &path, dir, limits)
    }

    fn read_file(archive: &mut Archive<'_>, path: &str, base: &str, limits: &Limits) -> Result<Self, PreviewError> {
        let mut relationships = Self::default();
        let Some(text) = archive.read_text(path)? else {
            return Ok(relationships);
        };
        let document = parse(&text, path, limits)?;
        for node in elements(document.root_element()).filter(|node| is(*node, "Relationship")) {
            let (Some(id), Some(kind), Some(target)) = (attr(node, "Id"), attr(node, "Type"), attr(node, "Target"))
            else {
                continue;
            };
            let kind = kind.rsplit('/').next().unwrap_or(kind).to_owned();
            if attr(node, "TargetMode").is_some_and(|mode| mode.eq_ignore_ascii_case("External")) {
                if kind == "hyperlink" {
                    relationships.links.insert(id.to_owned(), target.to_owned());
                }
                continue;
            }
            let target = resolve_path(base, target);
            relationships.by_kind.entry(kind).or_insert_with(|| target.clone());
            relationships.by_id.insert(id.to_owned(), target);
        }
        Ok(relationships)
    }

    /// O alvo da relação interna `id`.
    pub fn target(&self, id: &str) -> Option<&str> {
        self.by_id.get(id).map(String::as_str)
    }

    /// O endereço do link `id`, se ele leva para fora do documento.
    pub fn link(&self, id: &str) -> Option<&str> {
        self.links.get(id).map(String::as_str)
    }

    /// O alvo da primeira relação interna do tipo `kind`.
    pub fn target_of(&self, kind: &str) -> Option<&str> {
        self.by_kind.get(kind).map(String::as_str)
    }
}
