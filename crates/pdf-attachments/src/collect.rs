//! A busca das especificações de arquivo (`/Filespec`) pelos três caminhos do PDF.
//!
//! Aqui só se **encontra**: cada achado é a especificação, a origem e o que o caminho
//! acrescenta a ela (a chave da árvore de nomes, o texto da anotação). Ler o arquivo que a
//! especificação descreve é de [`crate::filespec`].
//!
//! O que a busca não conseguiu seguir também é resultado dela ([`Survey`]): uma referência
//! que não leva a lugar nenhum esconde uma parte da lista, e calar isso faria o app afirmar
//! que o PDF não tem anexos.

use std::collections::HashSet;

use lopdf::{Dictionary, Document, Object, ObjectId};

use crate::index::Origin;

/// A profundidade máxima da árvore de nomes. A especificação não fixa uma, e um leitor
/// recursivo sem teto é o alvo de quem constrói o PDF para estourar a pilha; árvores reais
/// têm dois ou três níveis.
const MAX_NAME_TREE_DEPTH: usize = 32;

/// O teto de citações seguidas, contando as repetidas. É folgado para a árvore, o `/AF` e
/// as anotações citarem cada anexo que o índice aceita, e corta o PDF que cita os mesmos
/// poucos arquivos milhões de vezes.
const MAX_CITATIONS: usize = 50_000;

/// Uma especificação de arquivo encontrada, com o que o caminho que a encontrou diz dela.
///
/// Os textos ficam como referência ao documento: há até [`MAX_CITATIONS`] achados, e uma
/// cópia por citação custaria muito mais que o arquivo.
pub struct Found<'a> {
    pub filespec: Filespec<'a>,
    pub origin: Origin,
    /// A chave da árvore de nomes, que é o nome do anexo quando a especificação não tem um.
    pub tree_key: Option<&'a Object>,
    /// O `/Contents` da anotação, que é a descrição quando a especificação não tem uma.
    pub annotation_text: Option<&'a Object>,
}

/// As duas formas da especificação de arquivo (PDF 32000-1 §7.11.2).
#[derive(Clone, Copy)]
pub enum Filespec<'a> {
    /// O dicionário, que pode trazer o arquivo dentro.
    Dictionary(&'a Dictionary),
    /// A forma simples: só o texto do caminho, que é sempre de arquivo externo.
    Path(&'a Object),
}

/// O que a busca encontrou e o que ela não conseguiu ler.
#[derive(Default)]
pub struct Survey<'a> {
    /// As especificações, na ordem em que um leitor as mostra: primeiro as do documento
    /// (árvore de nomes, depois `/AF` do catálogo), depois as das páginas, página a página.
    pub found: Vec<Found<'a>>,
    /// Se uma parte da lista não pôde ser lida: pode haver anexo que `found` não tem.
    pub incomplete: bool,
    /// Se alguma referência não levou aonde devia — sinal de tabela de referências errada,
    /// que uma nova leitura do arquivo pode resolver.
    pub suspect: bool,
}

/// Procura as especificações de arquivo do documento.
pub fn survey(document: &Document) -> Survey<'_> {
    let mut walker = Walker {
        document,
        survey: Survey::default(),
        visited: HashSet::new(),
    };
    if let Ok(catalog) = document.catalog() {
        if let Some(tree) = walker.name_tree(catalog) {
            walker.walk_name_tree(tree, 0);
        }
        walker.push_associated_files(catalog, Origin::Document);
    }
    let pages = document.get_pages();
    // Página que não se lê leva os anexos dela, e documento sem página nenhuma não existe.
    walker.survey.incomplete |= pages.is_empty();
    walker.survey.suspect |= pages.len() < declared_page_count(document);
    for (number, page_id) in pages {
        if let Ok(page) = document.get_dictionary(page_id) {
            let origin = Origin::Page { number };
            walker.push_file_annotations(page, origin);
            walker.push_associated_files(page, origin);
        }
    }
    walker.survey
}

/// Quantas páginas a raiz da árvore de páginas diz ter; ao menos uma.
fn declared_page_count(document: &Document) -> usize {
    document
        .catalog()
        .ok()
        .and_then(|catalog| resolve_dict(document, catalog.get(b"Pages").ok()))
        .and_then(|pages| document.dereference(pages.get(b"Count").ok()?).ok()?.1.as_i64().ok())
        .and_then(|count| usize::try_from(count).ok())
        .map_or(1, |count| count.max(1))
}

struct Walker<'a> {
    document: &'a Document,
    survey: Survey<'a>,
    /// Os nós da árvore e as listas já percorridos. Um nó repetido é ciclo; uma lista
    /// repetida — o mesmo `/AF` citado por todas as páginas — não traz anexo novo, e
    /// percorrê-la de novo a cada página multiplicaria o trabalho.
    visited: HashSet<ObjectId>,
}

impl<'a> Walker<'a> {
    fn name_tree(&mut self, catalog: &'a Dictionary) -> Option<&'a Object> {
        let names = self.dict(catalog.get(b"Names").ok())?;
        names.get(b"EmbeddedFiles").ok()
    }

    /// Percorre um nó da árvore de nomes: as folhas em `/Names` (pares chave–valor) e os
    /// filhos em `/Kids`.
    fn walk_name_tree(&mut self, node: &'a Object, depth: usize) {
        if depth > MAX_NAME_TREE_DEPTH {
            self.survey.incomplete = true;
            return;
        }
        let Some((id, node)) = self.resolve(Some(node)) else {
            return;
        };
        if !self.is_first_visit(id) {
            return;
        }
        let Ok(node) = node.as_dict() else {
            self.report_gap();
            return;
        };
        for pair in self.array(node.get(b"Names").ok()).chunks_exact(2) {
            let [key, value] = pair else { continue };
            if let Some(filespec) = self.filespec(Some(value)) {
                self.push(Found {
                    filespec,
                    origin: Origin::Document,
                    tree_key: Some(key),
                    annotation_text: None,
                });
            }
        }
        for kid in self.array(node.get(b"Kids").ok()) {
            self.walk_name_tree(kid, depth + 1);
        }
    }

    /// As anotações de uma página: as `/FileAttachment` são anexos, e qualquer uma pode ter
    /// arquivos associados.
    ///
    /// Anotação solta é comum — o programa que a apagou deixou a referência —, e por isso é
    /// só motivo de suspeita, não de dizer que a lista está incompleta.
    fn push_file_annotations(&mut self, page: &'a Dictionary, origin: Origin) {
        let Ok(annotations) = page.get(b"Annots") else { return };
        let Ok((id, annotations)) = self.document.dereference(annotations) else {
            self.survey.suspect = true;
            return;
        };
        if !self.is_first_visit(id) {
            return;
        }
        for annotation in annotations.as_array().map(Vec::as_slice).unwrap_or_default() {
            match self.document.dereference(annotation) {
                Ok((_, Object::Dictionary(annotation))) => self.push_annotation(annotation, origin),
                Ok(_) => {}
                Err(_) => self.survey.suspect = true,
            }
        }
    }

    fn push_annotation(&mut self, annotation: &'a Dictionary, origin: Origin) {
        let is_file_attachment = annotation
            .get(b"Subtype")
            .and_then(Object::as_name)
            .is_ok_and(|name| name == b"FileAttachment");
        if is_file_attachment && let Some(filespec) = self.filespec(annotation.get(b"FS").ok()) {
            self.push(Found {
                filespec,
                origin,
                tree_key: None,
                annotation_text: annotation.get(b"Contents").ok(),
            });
        }
        self.push_associated_files(annotation, origin);
    }

    /// A lista `/AF` de arquivos associados de um dicionário (catálogo, página ou anotação).
    fn push_associated_files(&mut self, owner: &'a Dictionary, origin: Origin) {
        let Some((id, files)) = self.resolve(owner.get(b"AF").ok()) else {
            return;
        };
        if !self.is_first_visit(id) {
            return;
        }
        // Há produtor que grava a especificação direto, sem a lista em volta.
        let files = match files {
            Object::Array(files) => files.as_slice(),
            single => std::slice::from_ref(single),
        };
        for entry in files {
            if let Some(filespec) = self.filespec(Some(entry)) {
                self.push(Found {
                    filespec,
                    origin,
                    tree_key: None,
                    annotation_text: None,
                });
            }
        }
    }

    fn filespec(&mut self, object: Option<&'a Object>) -> Option<Filespec<'a>> {
        match self.resolve(object)?.1 {
            Object::Dictionary(dict) => Some(Filespec::Dictionary(dict)),
            path @ Object::String(..) => Some(Filespec::Path(path)),
            _ => {
                self.report_gap();
                None
            }
        }
    }

    fn push(&mut self, found: Found<'a>) {
        if self.survey.found.len() < MAX_CITATIONS {
            self.survey.found.push(found);
        } else {
            self.survey.incomplete = true;
        }
    }

    /// Se o objeto `id` ainda não foi percorrido. O objeto direto, sem id, só tem um lugar
    /// de onde ser citado.
    fn is_first_visit(&mut self, id: Option<ObjectId>) -> bool {
        id.is_none_or(|id| self.visited.insert(id))
    }

    /// O objeto que `object` é, ou para o qual aponta. A chave ausente e o `null` não são
    /// falha; a referência que não leva a lugar nenhum é.
    fn resolve(&mut self, object: Option<&'a Object>) -> Option<(Option<ObjectId>, &'a Object)> {
        match self.document.dereference(object?) {
            Ok((_, Object::Null)) => None,
            Ok(resolved) => Some(resolved),
            Err(_) => {
                self.report_gap();
                None
            }
        }
    }

    fn dict(&mut self, object: Option<&'a Object>) -> Option<&'a Dictionary> {
        let dict = self.resolve(object)?.1.as_dict().ok();
        if dict.is_none() {
            self.report_gap();
        }
        dict
    }

    fn array(&mut self, object: Option<&'a Object>) -> &'a [Object] {
        let Some((_, object)) = self.resolve(object) else {
            return &[];
        };
        let items = object.as_array().map(Vec::as_slice);
        if items.is_err() {
            self.report_gap();
        }
        items.unwrap_or_default()
    }

    const fn report_gap(&mut self) {
        self.survey.incomplete = true;
        self.survey.suspect = true;
    }
}

/// O dicionário que `object` é, ou para o qual aponta.
pub fn resolve_dict<'a>(document: &'a Document, object: Option<&'a Object>) -> Option<&'a Dictionary> {
    document.dereference(object?).ok()?.1.as_dict().ok()
}

/// O array que `object` é, ou para o qual aponta.
pub fn resolve_array<'a>(document: &'a Document, object: Option<&'a Object>) -> Option<&'a [Object]> {
    document.dereference(object?).ok()?.1.as_array().ok().map(Vec::as_slice)
}
