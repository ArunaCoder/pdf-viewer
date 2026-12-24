//! A abertura do documento: só os objetos que levam aos anexos ou às assinaturas, e só o que
//! interessa de cada um.
//!
//! O PDF inteiro na memória custa várias vezes o tamanho do arquivo, e num arquivo montado
//! para isso custa milhares de vezes. Aqui o leitor ([`crate::pdf`]) parte do catálogo, segue
//! as chaves que o crate consulta ([`Scope`]) e deixa o resto — páginas desenhadas, imagens,
//! fontes, anotações comuns — onde está. O conteúdo dos streams também fica no arquivo, e
//! quem o quer recebe a posição dele ([`Content`]).

use std::collections::HashMap;

use lopdf::{Dictionary, Document, Object, ObjectId, Stream};

use crate::budget::Budget;
use crate::cipher::Cipher;
use crate::error::OpenError;
use crate::pdf::{Content, Pdf, has_type};
use crate::syntax::{ENTRY_BYTES, ITEM_BYTES};
use crate::xref::{Place, Table, scan};

/// O teto do que se guarda dos objetos lidos, somados. Uma página sem anotação de anexo ocupa
/// perto de 1 KB, e cada anexo, uns poucos.
const MAX_GRAPH_BYTES: usize = 128 * 1024 * 1024;

/// O que se procura no documento, que decide que chaves se seguem.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scope {
    /// Os arquivos anexados, e como o documento pede para mostrá-los.
    Attachments,
    /// As assinaturas dos campos do formulário.
    Signatures,
}

impl Scope {
    /// Se `key` leva a algo que se consulta. O que não está aqui não chega ao documento
    /// carregado: quem passar a ler uma chave nova precisa acrescentá-la.
    fn wants(self, key: &[u8]) -> bool {
        match self {
            Self::Attachments => matches!(
                key,
                // A árvore de páginas e a de nomes.
                b"Type" | b"Subtype" | b"Pages" | b"Kids" | b"Count" | b"Names" | b"EmbeddedFiles"
                // As anotações e os arquivos associados.
                | b"Annots" | b"Contents" | b"FS" | b"AF" | b"AFRelationship"
                // A especificação de arquivo.
                | b"UF" | b"F" | b"Unix" | b"Mac" | b"DOS" | b"EF" | b"Desc"
                // O stream que guarda o arquivo.
                | b"Params" | b"Size" | b"CreationDate" | b"ModDate" | b"CheckSum" | b"Length" | b"Filter"
                | b"DecodeParms" | b"Predictor" | b"Columns" | b"Colors" | b"BitsPerComponent" | b"EarlyChange"
                // O portfólio e a abertura do painel.
                | b"PageMode" | b"Collection" | b"View" | b"D" | b"Folders" | b"ID" | b"Name" | b"Next" | b"Child"
            ),
            Self::Signatures => matches!(
                key,
                b"Type"
                    | b"SubFilter"
                    | b"AcroForm"
                    | b"Fields"
                    | b"Kids"
                    | b"FT"
                    | b"V"
                    | b"ByteRange"
                    | b"Name"
                    | b"M"
                    | b"Reason"
                    | b"Location"
                    // As páginas, pelos campos que o formulário não lista.
                    | b"Subtype"
                    | b"Pages"
                    | b"Count"
                    | b"Annots"
                    | b"Parent"
            ),
        }
    }
}

/// O documento com os objetos que se consultam, e onde está o conteúdo dos streams deles.
pub struct Loaded {
    pub document: Document,
    pub contents: HashMap<ObjectId, Content>,
    /// De que posição do arquivo saiu cada dicionário com `/ByteRange`.
    pub signed_at: HashMap<ObjectId, usize>,
    /// Se a leitura já foi pela varredura, e repeti-la não traria nada de novo.
    pub was_scanned: bool,
    /// Se há no arquivo partes danificadas, que podiam levar a algo que se consulta: entre os
    /// objetos citados e, na varredura, em qualquer lugar.
    pub has_losses: bool,
}

/// Abre o PDF pela tabela de referências dele, como qualquer leitor; se ela não se lê ou não
/// leva a um catálogo, pela varredura.
pub fn load(bytes: &[u8], password: Option<&str>, scope: Scope, budget: &Budget) -> Result<Loaded, OpenError> {
    match open_by_table(bytes, password, budget) {
        Ok(Some(pdf)) => Ok(graph(&pdf, scope, false)),
        Err(error @ (OpenError::PasswordRequired | OpenError::WrongPassword)) => Err(error),
        Ok(None) | Err(_) => load_scanning(bytes, password, scope, budget),
    }
}

/// Abre o PDF varrendo o arquivo atrás dos objetos, sem olhar a tabela de referências.
pub fn load_scanning(bytes: &[u8], password: Option<&str>, scope: Scope, budget: &Budget) -> Result<Loaded, OpenError> {
    match open_by_scan(bytes, password, budget) {
        Ok(pdf) => Ok(graph(&pdf, scope, true)),
        // O que falta por ter passado dos limites não é defeito do arquivo.
        Err(OpenError::MissingCatalog | OpenError::Malformed) if budget.was_exceeded() => Err(OpenError::TooCostly),
        Err(error) => Err(error),
    }
}

/// O PDF pela tabela declarada, ou nada se ela não se lê ou não leva a um catálogo.
fn open_by_table<'a>(
    bytes: &'a [u8],
    password: Option<&str>,
    budget: &'a Budget,
) -> Result<Option<Pdf<'a>>, OpenError> {
    let mut pdf = Pdf::new(bytes, budget);
    let Ok(table) = Table::declared(&pdf) else {
        return Ok(None);
    };
    pdf.table = table;
    pdf.cipher = Cipher::open(&pdf, password)?;
    Ok(has_catalog(&pdf).then_some(pdf))
}

fn open_by_scan<'a>(bytes: &'a [u8], password: Option<&str>, budget: &'a Budget) -> Result<Pdf<'a>, OpenError> {
    let mut pdf = Pdf::new(bytes, budget);
    let found = scan(&pdf).map_err(|_| OpenError::TooCostly)?;
    pdf.table = found.table;
    if pdf.table.is_empty() {
        return Err(OpenError::Malformed);
    }
    pdf.cipher = Cipher::open(&pdf, password)?;
    // Os objetos comprimidos só se listam depois da cifra, que cobre o stream deles.
    for &(number, offset) in &found.containers {
        if pdf.table.place(number) != Some(Place::At(offset)) {
            continue;
        }
        let Ok(container) = pdf.container(number) else { continue };
        for member in container.numbers() {
            let is_newer = match pdf.table.place(member) {
                Some(Place::At(other)) => other < offset,
                _ => true,
            };
            if is_newer && member != number {
                let mut table = std::mem::take(&mut pdf.table);
                let stored = table.set(&pdf, member, Place::In(number), true);
                pdf.table = table;
                stored.map_err(|_| OpenError::TooCostly)?;
            }
        }
    }
    if !has_catalog(&pdf) {
        // O `/Root` não leva ao catálogo: vale o último objeto que se diz um, o da gravação
        // mais recente.
        let catalog = found.catalog.or_else(|| compressed_catalog(&pdf, &found.containers));
        pdf.table.trailer.root = Some(catalog.ok_or(OpenError::MissingCatalog)?);
    }
    Ok(pdf)
}

/// O catálogo entre os objetos comprimidos.
fn compressed_catalog(pdf: &Pdf<'_>, containers: &[(u32, usize)]) -> Option<ObjectId> {
    containers.iter().rev().find_map(|&(container, _)| {
        let numbers = pdf.container(container).ok()?;
        numbers
            .numbers()
            .map(|number| (number, 0))
            .find(|&id| pdf.object(id).is_ok_and(|found| has_type(&found.object, b"Catalog")))
    })
}

/// Se o `/Root` leva a um catálogo de fato: o que tem a árvore de páginas.
fn has_catalog(pdf: &Pdf<'_>) -> bool {
    pdf.table
        .trailer
        .root
        .and_then(|root| pdf.object(root).ok())
        .is_some_and(|found| found.object.as_dict().is_ok_and(|catalog| catalog.has(b"Pages")))
}

/// Junta os objetos que `scope` alcança a partir do catálogo.
///
/// Os que ficam de fora por causa dos limites somem como os que o PDF não tem, e é
/// [`Budget::was_exceeded`] que diz a diferença. Por isso as páginas vêm por último: se algo
/// tiver de faltar, que não seja a lista de anexos do documento.
fn graph(pdf: &Pdf<'_>, scope: Scope, was_scanned: bool) -> Loaded {
    let mut graph = Graph {
        scope,
        pending: Vec::new(),
        pages: None,
        weight: 0,
    };
    let mut document = Document::new();
    let mut contents = HashMap::new();
    let mut signed_at = HashMap::new();
    if let Some(root) = pdf.table.trailer.root {
        document.trailer.set("Root", root);
        graph.pending.push(root);
    }
    while let Some(id) = graph.pending.pop().or_else(|| graph.pages.take()) {
        if pdf.budget.is_exhausted() {
            break;
        }
        if document.objects.contains_key(&id) {
            continue;
        }
        // O que não se lê fica faltando, e quem segue a referência é que dá pela falta.
        let Ok(found) = pdf.object(id) else {
            if pdf.is_damaged(id) {
                pdf.note_loss();
            }
            continue;
        };
        let pruned = graph.pruned(found.object, found.stream_start.is_some());
        if graph.weight > MAX_GRAPH_BYTES {
            pdf.budget.refuse();
            break;
        }
        let object = match (pruned, found.stream_start) {
            (Object::Dictionary(dict), Some(start)) => {
                contents.insert(id, pdf.content(found.id, &dict, start));
                Object::Stream(Stream::with_position(dict, start))
            }
            (object, _) => object,
        };
        if let Some(Place::At(at)) = pdf.table.place(id.0)
            && object.as_dict().is_ok_and(|dict| dict.has(b"ByteRange"))
        {
            signed_at.insert(id, at);
        }
        document.objects.insert(id, object);
    }
    Loaded {
        document,
        contents,
        signed_at,
        was_scanned,
        has_losses: pdf.has_losses(),
    }
}

/// A poda dos objetos e a lista dos que ainda faltam ler.
struct Graph {
    scope: Scope,
    /// Os objetos por ler, o próximo no fim.
    pending: Vec<ObjectId>,
    /// A raiz da árvore de páginas, que se lê depois do resto.
    pages: Option<ObjectId>,
    /// O que os objetos guardados ocupam.
    weight: usize,
}

impl Graph {
    /// `object` só com as chaves que se consultam, anotando as referências que ele faz.
    fn pruned(&mut self, object: Object, is_stream: bool) -> Object {
        let first = self.pending.len();
        let pruned = self.prune(object, is_stream);
        // Lidas do fim para o começo, saem na ordem em que o objeto as faz.
        if let Some(added) = self.pending.get_mut(first..) {
            added.reverse();
        }
        pruned
    }

    fn prune(&mut self, object: Object, is_stream: bool) -> Object {
        self.weight += ITEM_BYTES;
        match object {
            Object::Reference(id) => {
                self.pending.push(id);
                Object::Reference(id)
            }
            Object::Array(items) => Object::Array(items.into_iter().map(|item| self.prune(item, false)).collect()),
            Object::Dictionary(dict) => self.prune_dictionary(dict, is_stream),
            Object::String(text, format) => {
                self.weight += text.len();
                Object::String(text, format)
            }
            Object::Name(name) => {
                self.weight += name.len();
                Object::Name(name)
            }
            other => other,
        }
    }

    fn prune_dictionary(&mut self, dict: Dictionary, is_stream: bool) -> Object {
        let subtype = dict.get(b"Subtype").and_then(Object::as_name).unwrap_or_default();
        let is_clip = subtype == b"FileAttachment";
        let is_annotation = !is_stream && !subtype.is_empty() && !has_other_type(&dict);
        // Um link, um carimbo, um comentário: não tem arquivo nem assinatura, e são quase todas.
        // Já o campo de assinatura costuma ser a própria anotação que o desenha.
        let is_wanted = match self.scope {
            Scope::Attachments => is_clip || dict.has(b"AF"),
            Scope::Signatures => subtype == b"Widget" || dict.has(b"FT"),
        };
        if is_annotation && !is_wanted {
            return Object::Null;
        }
        let mut kept = Dictionary::new();
        for (key, value) in dict {
            // O `/Contents` de uma anotação é texto; o da página é o desenho dela.
            if !self.scope.wants(&key) || (key == b"Contents" && !is_clip) {
                continue;
            }
            self.weight += ENTRY_BYTES + key.len();
            let value = match value {
                // Só a do catálogo espera, e ela vem primeiro: `/Pages` também é uma chave do
                // dicionário `/Names`.
                Object::Reference(pages) if key == b"Pages" && self.pages.is_none() => {
                    self.pages = Some(pages);
                    value
                }
                value => self.prune(value, false),
            };
            kept.set(key, value);
        }
        Object::Dictionary(kept)
    }
}

/// Se o dicionário se diz de um tipo que não é o de anotação.
fn has_other_type(dict: &Dictionary) -> bool {
    dict.get_type().is_ok_and(|name| name != b"Annot")
}
