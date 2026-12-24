//! As assinaturas digitais de um PDF, como o próprio arquivo as descreve.
//!
//! Aqui se **lê**, não se valida. Nome, data, motivo e local são texto escrito por quem
//! gerou o arquivo, e nenhum certificado é conferido. O que o módulo afirma por conta
//! própria é a **cobertura**: que parte do arquivo a assinatura abrange (`/ByteRange`,
//! PDF 32000-1 §12.8.1) e se há conteúdo gravado depois dela.
//!
//! # Limites
//!
//! Os campos do formulário são uma árvore de referências do autor do PDF. A travessia tem
//! profundidade máxima, não repete nó e para num total de visitas — a mesma lista de filhos
//! pode ser citada por milhares de campos, e o custo cresceria com o produto dos dois.
//!
//! Onde ela não chegou pode haver uma assinatura, e "não assinado" é uma afirmação: sem ter
//! percorrido tudo e sem ter achado nenhuma, o resultado é [`OpenError::UnreadableSignatures`].

use std::collections::HashSet;

use lopdf::{Dictionary, Document, Object, ObjectId};
use memchr::memmem;

use crate::budget::Budget;
use crate::collect::resolve_array;
use crate::date::PdfDate;
use crate::error::OpenError;
use crate::load::{Loaded, Scope, load, load_scanning};
use crate::syntax::is_whitespace;
use crate::text::display_text;

/// A profundidade máxima da árvore de campos; a de um formulário real tem três ou quatro
/// níveis.
const MAX_FIELD_DEPTH: usize = 32;

/// O teto de campos visitados. Formulários reais têm centenas.
const MAX_FIELD_VISITS: usize = 100_000;

/// O teto de assinaturas listadas.
const MAX_SIGNATURES: usize = 200;

/// O maior valor de assinatura (`/Contents`) que se confere. Um com a cadeia de certificados
/// e as listas de revogação embutidas tem dezenas de KB.
const MAX_CONTENTS_BYTES: usize = 8 * 1024 * 1024;

/// O teto de cada texto exibido, em caracteres.
const MAX_TEXT_CHARS: usize = 300;

/// Uma assinatura do documento. Tudo o que é texto ou data é o que o arquivo **diz**.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Signature {
    /// Se é a assinatura de alguém ou um carimbo de tempo.
    pub kind: SignatureKind,
    /// O nome de quem assinou (`/Name`), quando declarado.
    pub signer: Option<String>,
    /// A data declarada (`/M`), que não é a de um carimbo de tempo conferido.
    pub signed_at: Option<PdfDate>,
    /// O motivo declarado.
    pub reason: Option<String>,
    /// O local declarado.
    pub location: Option<String>,
    /// Que parte do arquivo a assinatura abrange.
    pub coverage: Coverage,
}

/// O papel da assinatura.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SignatureKind {
    /// A assinatura de uma pessoa ou de um sistema.
    Signature,
    /// Um carimbo de tempo do documento (`/DocTimeStamp`), que atesta uma data, e não um
    /// signatário.
    Timestamp,
}

/// Que parte do arquivo, como ele está, a assinatura abrange.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Coverage {
    /// O arquivo inteiro: nada foi gravado depois dela.
    WholeDocument,
    /// O arquivo como era ao ser assinado; depois veio ao menos outra assinatura, que
    /// abrange o que foi gravado até ela.
    BeforeLaterSignature,
    /// O arquivo como era ao ser assinado; o que foi gravado depois nenhuma assinatura
    /// abrange.
    ChangedAfter,
    /// Os intervalos não descrevem um começo contínuo do arquivo: há conteúdo no meio que a
    /// assinatura não abrange, ou eles não fazem sentido para este arquivo.
    Incomplete,
}

/// As assinaturas do PDF em `bytes`, da mais antiga para a mais nova.
///
/// O documento sem assinatura, que é quase todos, não chega a ser interpretado: o
/// `/ByteRange` descreve posições do arquivo e por isso é gravado sempre às claras, e a
/// ausência dele nos bytes basta.
///
/// Se a tabela de referências não leva a todos os campos, o arquivo é relido por varredura, e
/// vale a leitura que achar mais.
///
/// # Errors
///
/// Os de [`crate::AttachmentIndex::open`] — senha que falta ou não serve, e PDF que não se
/// interpreta —, e [`OpenError::UnreadableSignatures`].
pub fn read(bytes: &[u8], password: Option<&str>) -> Result<Vec<Signature>, OpenError> {
    if memmem::find(bytes, b"/ByteRange").is_none() {
        return Ok(Vec::new());
    }
    let budget = Budget::for_file(bytes.len());
    let loaded = load(bytes, password, Scope::Signatures, &budget)?;
    let first = Reading::of(&loaded, bytes);
    let second = if first.has_gap && !loaded.was_scanned && !budget.was_exceeded() {
        load_scanning(bytes, password, Scope::Signatures, &budget)
            .ok()
            .map(|loaded| Reading::of(&loaded, bytes))
    } else {
        None
    };
    // A lista pela metade esconderia uma assinatura, e isso não se cala.
    if budget.was_exceeded() {
        return Err(OpenError::TooCostly);
    }
    // A varredura também chega à versão antiga do objeto que se perdeu, e ela não assina nada.
    let has_gap = first.has_gap;
    let best = match second {
        Some(second) if second.score() > first.score() => second,
        _ => first,
    };
    if has_gap && best.signatures.is_empty() {
        return Err(OpenError::UnreadableSignatures);
    }
    Ok(best.signatures)
}

/// O que uma leitura do documento achou.
struct Reading {
    signatures: Vec<Signature>,
    /// Se há campo a que ela não chegou.
    has_gap: bool,
}

impl Reading {
    fn of(loaded: &Loaded, bytes: &[u8]) -> Self {
        let document = &loaded.document;
        let (dictionaries, has_gap) = signature_dictionaries(document);
        let mut found: Vec<(Option<usize>, &Dictionary)> = dictionaries
            .into_iter()
            .map(|dict| (covered_end(document, dict, bytes), dict))
            .collect();
        // Cada assinatura nova abrange as anteriores, então a ordem do fim é a de quem assinou
        // primeiro; a que não se situa no arquivo vai por último.
        found.sort_by_key(|(end, _)| end.unwrap_or(usize::MAX));

        let content_end = content_end(bytes);
        let last_end = found.iter().filter_map(|(end, _)| *end).max();
        Self {
            signatures: found
                .into_iter()
                .map(|(end, dict)| describe(document, dict, coverage(end, last_end, content_end)))
                .collect(),
            has_gap: has_gap || loaded.has_losses,
        }
    }

    /// Entre duas leituras do mesmo arquivo vale a que achou mais e, com o mesmo tanto, a que
    /// chegou a tudo.
    const fn score(&self) -> (usize, bool) {
        (self.signatures.len(), !self.has_gap)
    }
}

fn coverage(end: Option<usize>, last_end: Option<usize>, content_end: usize) -> Coverage {
    match end {
        None => Coverage::Incomplete,
        Some(_) if end < last_end => Coverage::BeforeLaterSignature,
        Some(end) if end >= content_end => Coverage::WholeDocument,
        Some(_) => Coverage::ChangedAfter,
    }
}

fn describe(document: &Document, dict: &Dictionary, coverage: Coverage) -> Signature {
    let text = |key: &[u8]| {
        dict.get(key)
            .ok()
            .and_then(|value| display_text(document, value))
            .map(shortened)
    };
    Signature {
        kind: if is_timestamp(dict) {
            SignatureKind::Timestamp
        } else {
            SignatureKind::Signature
        },
        signer: text(b"Name"),
        signed_at: text(b"M").and_then(|date| PdfDate::parse(&date)),
        reason: text(b"Reason"),
        location: text(b"Location"),
        coverage,
    }
}

fn is_timestamp(dict: &Dictionary) -> bool {
    let names = |key: &[u8], expected: &[u8]| {
        dict.get(key)
            .and_then(Object::as_name)
            .is_ok_and(|name| name == expected)
    };
    names(b"Type", b"DocTimeStamp") || names(b"SubFilter", b"ETSI.RFC3161")
}

fn shortened(text: String) -> String {
    match text.char_indices().nth(MAX_TEXT_CHARS) {
        Some((cut, _)) => format!("{}…", text.get(..cut).unwrap_or_default()),
        None => text,
    }
}

// ── Cobertura ───────────────────────────────────────────────────────────────

/// Onde termina o trecho que a assinatura abrange, se ele começa no início do arquivo e a
/// única interrupção é o próprio valor da assinatura; `None` em qualquer outra forma.
fn covered_end(document: &Document, dict: &Dictionary, bytes: &[u8]) -> Option<usize> {
    let ranges = resolve_array(document, dict.get(b"ByteRange").ok())?;
    let [start, before, after, rest] = ranges else {
        return None;
    };
    let number = |object| {
        let (_, value) = document.dereference(object).ok()?;
        usize::try_from(value.as_i64().ok()?).ok()
    };
    let (gap_start, gap_end) = (number(before)?, number(after)?);
    if number(start)? != 0 || !is_signature_value(bytes.get(gap_start..gap_end)?) {
        return None;
    }
    gap_end.checked_add(number(rest)?).filter(|&end| end <= bytes.len())
}

/// Se `gap` é só o valor da assinatura, em hexadecimal. É a conferência que importa: no
/// intervalo que ela não abrange, qualquer outra coisa seria conteúdo sem assinatura.
fn is_signature_value(gap: &[u8]) -> bool {
    let digits = gap.strip_prefix(b"<").unwrap_or(gap);
    let digits = digits.strip_suffix(b">").unwrap_or(digits);
    !digits.is_empty()
        && digits.len() <= MAX_CONTENTS_BYTES
        && digits
            .iter()
            .all(|&byte| byte.is_ascii_hexdigit() || is_whitespace(byte))
}

/// Onde termina o conteúdo do arquivo, sem o espaço em branco do fim — a quebra de linha que
/// um programa de e-mail acrescenta não é alteração do documento.
fn content_end(bytes: &[u8]) -> usize {
    bytes
        .iter()
        .rposition(|byte| !is_whitespace(*byte))
        .map_or(0, |last| last + 1)
}

// ── Travessia ───────────────────────────────────────────────────────────────

/// Os dicionários de assinatura dos campos do formulário, cada um uma vez, e se há campo a que
/// a travessia não chegou.
fn signature_dictionaries(document: &Document) -> (Vec<&Dictionary>, bool) {
    let mut walk = FieldWalk {
        document,
        visited: HashSet::new(),
        visits_left: MAX_FIELD_VISITS,
        found: Vec::new(),
        has_gap: false,
    };
    if let Ok(catalog) = document.catalog()
        && let Some(form) = walk.dict(catalog, b"AcroForm")
    {
        walk.children(form, b"Fields", false, 0);
    }
    (walk.found, walk.has_gap)
}

struct FieldWalk<'a> {
    document: &'a Document,
    visited: HashSet<ObjectId>,
    visits_left: usize,
    found: Vec<&'a Dictionary>,
    has_gap: bool,
}

impl<'a> FieldWalk<'a> {
    fn children(&mut self, parent: &'a Dictionary, key: &[u8], signature: bool, depth: usize) {
        let Some((_, children)) = self.entry(parent, key) else {
            return;
        };
        let Ok(children) = children.as_array() else {
            self.has_gap = true;
            return;
        };
        for child in children {
            if depth > MAX_FIELD_DEPTH || self.visits_left == 0 || self.found.len() >= MAX_SIGNATURES {
                self.has_gap = true;
                return;
            }
            self.visits_left -= 1;
            if let Some(field) = self.first_visit(child) {
                self.field(field, signature, depth);
            }
        }
    }

    /// Um campo e os filhos dele. O tipo do campo (`/FT`) é herdado do pai quando o filho não
    /// o declara (PDF 32000-1 §12.7.3.1).
    fn field(&mut self, field: &'a Dictionary, inherited: bool, depth: usize) {
        let signature = field
            .get(b"FT")
            .and_then(Object::as_name)
            .map_or(inherited, |name| name == b"Sig");
        if signature
            && let Some(value) = field.get(b"V").ok().and_then(|value| self.first_visit(value))
            && value.has(b"ByteRange")
        {
            self.found.push(value);
        }
        self.children(field, b"Kids", signature, depth + 1);
    }

    /// O dicionário de `object`, se ainda não passou por aqui.
    fn first_visit(&mut self, object: &'a Object) -> Option<&'a Dictionary> {
        let (id, object) = self.resolve(object)?;
        if id.is_some_and(|id| !self.visited.insert(id)) {
            return None;
        }
        let dict = object.as_dict().ok();
        self.has_gap |= dict.is_none();
        dict
    }

    fn dict(&mut self, parent: &'a Dictionary, key: &[u8]) -> Option<&'a Dictionary> {
        let dict = self.entry(parent, key)?.1.as_dict().ok();
        self.has_gap |= dict.is_none();
        dict
    }

    fn entry(&mut self, parent: &'a Dictionary, key: &[u8]) -> Option<(Option<ObjectId>, &'a Object)> {
        self.resolve(parent.get(key).ok()?)
    }

    /// O objeto que `object` é, ou para o qual aponta. O `null` não é nada, e a referência que
    /// não leva a lugar nenhum pode ser qualquer coisa.
    fn resolve(&mut self, object: &'a Object) -> Option<(Option<ObjectId>, &'a Object)> {
        match self.document.dereference(object) {
            Ok((_, Object::Null)) => None,
            Ok(resolved) => Some(resolved),
            Err(_) => {
                self.has_gap = true;
                None
            }
        }
    }
}
