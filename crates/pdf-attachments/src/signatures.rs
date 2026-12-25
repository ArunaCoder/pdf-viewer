//! As assinaturas digitais de um PDF, como o próprio arquivo as descreve.
//!
//! Aqui se **lê**, não se confere. Nome, data, motivo e local são texto escrito por quem
//! gerou o arquivo, e nenhum certificado é olhado. O que o módulo afirma por conta
//! própria é a **cobertura**: que parte do arquivo a assinatura abrange (`/ByteRange`,
//! PDF 32000-1 §12.8.1) e se há conteúdo gravado depois dela. Se a assinatura vale é
//! pergunta do crate `signature-check`, que parte do que o [`Seal`] separa.
//!
//! # Limites
//!
//! Os campos do formulário são uma árvore de referências do autor do PDF. A travessia tem
//! profundidade máxima, não repete nó e para num total de visitas — a mesma lista de filhos
//! pode ser citada por milhares de campos, e o custo cresceria com o produto dos dois.
//!
//! Onde ela não chegou pode haver uma assinatura, e "não assinado" é uma afirmação: sem ter
//! percorrido tudo e sem ter achado nenhuma, o resultado é [`OpenError::UnreadableSignatures`].
//! Tendo achado alguma, a lista se declara incompleta ([`Signatures::is_incomplete`]).

use std::collections::HashSet;

use lopdf::{Dictionary, Document, Object, ObjectId};
use memchr::{memchr_iter, memmem};

use crate::budget::Budget;
use crate::collect::{resolve_array, resolve_dict};
use crate::date::PdfDate;
use crate::error::OpenError;
use crate::load::{Loaded, Scope, load, load_scanning};
use crate::pages::pages;
use crate::seal::{Covered, MAX_CONTENTS_BYTES, is_timestamp, seal};
use crate::syntax::{decode_name, is_regular, is_whitespace};
use crate::text::display_text;

pub use crate::seal::{Detached, Profile, Seal};

/// A profundidade máxima da árvore de campos; a de um formulário real tem três ou quatro
/// níveis.
const MAX_FIELD_DEPTH: usize = 32;

/// O teto de campos visitados. Formulários reais têm centenas.
const MAX_FIELD_VISITS: usize = 100_000;

/// O teto de assinaturas listadas.
const MAX_SIGNATURES: usize = 200;

/// O teto de cada texto exibido, em caracteres.
const MAX_TEXT_CHARS: usize = 300;

/// As assinaturas de um documento.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Signatures {
    /// As que se leram, da mais antiga para a mais nova.
    pub found: Vec<Signature>,
    /// Se pode haver outras, numa parte do arquivo que não se leu.
    pub is_incomplete: bool,
}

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
    /// Se há como conferi-la, e com quê.
    pub seal: Seal,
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

/// As assinaturas do PDF em `bytes`.
///
/// O documento sem assinatura, que é quase todos, não chega a ser interpretado: o
/// `/ByteRange` descreve posições do arquivo e por isso é gravado sempre às claras, e a
/// ausência dele nos bytes, em qualquer das formas de o escrever, basta.
///
/// Se a tabela de referências não leva a todos os campos, o arquivo é relido por varredura, e
/// vale a leitura que achar mais.
///
/// # Errors
///
/// Os de [`crate::AttachmentIndex::open`] — senha que falta ou não serve, e PDF que não se
/// interpreta —, e [`OpenError::UnreadableSignatures`].
pub fn read(bytes: &[u8], password: Option<&str>) -> Result<Signatures, OpenError> {
    if !names_a_range(bytes) {
        return Ok(Signatures::default());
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
    // A lista pela metade esconderia uma assinatura, e isso não se cala. Já o formulário lido por
    // inteiro diz quem assinou, e as páginas, que vêm depois, só o conferem.
    if budget.was_exceeded() && (first.has_form_gap || first.signatures.is_empty()) {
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
    Ok(Signatures {
        found: best.signatures,
        is_incomplete: best.has_gap || budget.was_exceeded(),
    })
}

/// Se o nome `/ByteRange` aparece em `bytes`, às claras ou com letras trocadas pelo código delas.
fn names_a_range(bytes: &[u8]) -> bool {
    const NAME: &[u8] = b"ByteRange";
    memmem::find(bytes, b"/ByteRange").is_some()
        || memchr_iter(b'#', bytes).any(|code| {
            // Do primeiro código do nome até a barra há, no máximo, as outras letras dele.
            let before = bytes.get(code.saturating_sub(NAME.len())..code).unwrap_or_default();
            let Some(letters) = before.iter().rev().position(|&byte| byte == b'/') else {
                return false;
            };
            // Todas trocadas, e mais uma, para o nome mais comprido não passar por ele.
            let rest = bytes.get(code - letters..).unwrap_or_default();
            let length = rest
                .iter()
                .take(NAME.len() * 3 + 1)
                .take_while(|&&byte| is_regular(byte))
                .count();
            decode_name(rest.get(..length).unwrap_or_default()) == NAME
        })
}

/// O que uma leitura do documento achou.
struct Reading {
    signatures: Vec<Signature>,
    /// Se há campo do formulário a que ela não chegou.
    has_form_gap: bool,
    /// Se há campo a que ela não chegou, no formulário ou nas páginas.
    has_gap: bool,
}

impl Reading {
    fn of(loaded: &Loaded, bytes: &[u8]) -> Self {
        let document = &loaded.document;
        let mut walk = FieldWalk::new(document);
        walk.form();
        let has_form_gap = walk.has_gap;
        walk.widgets();
        let mut found: Vec<(Option<Covered>, &Dictionary)> = walk
            .found
            .into_iter()
            .map(|dict| (covered(document, dict, bytes), dict))
            .collect();
        let end_of = |covered: &Option<Covered>| covered.as_ref().map(|covered| covered.end);
        // Cada assinatura nova abrange as anteriores, então a ordem do fim é a de quem assinou
        // primeiro; a que não se situa no arquivo vai por último.
        found.sort_by_key(|(covered, _)| end_of(covered).unwrap_or(usize::MAX));

        let content_end = content_end(bytes);
        let last_end = found.iter().filter_map(|(covered, _)| end_of(covered)).max();
        Self {
            signatures: found
                .into_iter()
                .map(|(covered, dict)| {
                    let seal = seal(document, dict, covered.as_ref(), &loaded.signed_at, bytes);
                    describe(document, dict, coverage(end_of(&covered), last_end, content_end), seal)
                })
                .collect(),
            has_form_gap,
            has_gap: walk.has_gap || loaded.has_losses,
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

fn describe(document: &Document, dict: &Dictionary, coverage: Coverage, seal: Seal) -> Signature {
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
        seal,
    }
}

fn shortened(text: String) -> String {
    match text.char_indices().nth(MAX_TEXT_CHARS) {
        Some((cut, _)) => format!("{}…", text.get(..cut).unwrap_or_default()),
        None => text,
    }
}

// ── Cobertura ───────────────────────────────────────────────────────────────

/// O trecho que a assinatura abrange, se ele começa no início do arquivo e a única interrupção
/// é o próprio valor da assinatura; `None` em qualquer outra forma.
fn covered(document: &Document, dict: &Dictionary, bytes: &[u8]) -> Option<Covered> {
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
    let end = gap_end.checked_add(number(rest)?).filter(|&end| end <= bytes.len())?;
    Some(Covered {
        hole: gap_start..gap_end,
        end,
    })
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

/// A procura dos dicionários de assinatura, cada um uma vez.
struct FieldWalk<'a> {
    document: &'a Document,
    visited: HashSet<ObjectId>,
    visits_left: usize,
    found: Vec<&'a Dictionary>,
    has_gap: bool,
}

impl<'a> FieldWalk<'a> {
    fn new(document: &'a Document) -> Self {
        Self {
            document,
            visited: HashSet::new(),
            visits_left: MAX_FIELD_VISITS,
            found: Vec::new(),
            has_gap: false,
        }
    }

    /// Os campos que o formulário lista.
    fn form(&mut self) {
        if let Ok(catalog) = self.document.catalog()
            && let Some(form) = self.dict(catalog, b"AcroForm")
        {
            self.children(form, b"Fields", true, 0);
        }
    }

    /// Os campos que só se acham pela anotação que os desenha na página: há produtor que não os
    /// põe na lista do formulário, e os outros leitores os mostram.
    fn widgets(&mut self) {
        let pages = pages(self.document);
        self.has_gap |= pages.has_gap;
        for (_, page) in pages.found {
            let Some((id, annotations)) = self.entry(page, b"Annots") else {
                continue;
            };
            if id.is_some_and(|id| !self.visited.insert(id)) {
                continue;
            }
            for annotation in annotations.as_array().map(Vec::as_slice).unwrap_or_default() {
                if resolve_dict(self.document, Some(annotation)).is_none() {
                    continue;
                }
                if self.is_at_limit(0) {
                    return;
                }
                self.widget(annotation);
            }
        }
    }

    /// O campo de uma anotação: o do alto da fila de pais dela, que é o que a lista do formulário
    /// teria, e ela mesma, se ele não a tem entre os filhos.
    fn widget(&mut self, annotation: &'a Object) {
        let mut top = annotation;
        let mut signature = None;
        for _ in 0..MAX_FIELD_DEPTH {
            let Some(field) = resolve_dict(self.document, Some(top)) else {
                break;
            };
            signature = signature.or_else(|| self.own_type(field));
            match field.get(b"Parent") {
                Ok(parent) => top = parent,
                Err(_) => break,
            }
        }
        let child = (!std::ptr::eq(top, annotation)).then_some((annotation, signature.unwrap_or(true)));
        for (field, inherited) in [Some((top, true)), child].into_iter().flatten() {
            let is_field = resolve_dict(self.document, Some(field)).is_some();
            if is_field && let Some(field) = self.first_visit(field) {
                self.field(field, inherited, 0);
            }
        }
    }

    /// Se a travessia tem de parar aqui; se não, conta mais uma visita.
    const fn is_at_limit(&mut self, depth: usize) -> bool {
        let is_at_limit = depth > MAX_FIELD_DEPTH || self.visits_left == 0 || self.found.len() >= MAX_SIGNATURES;
        if is_at_limit {
            self.has_gap = true;
        } else {
            self.visits_left -= 1;
        }
        is_at_limit
    }

    /// Se o próprio campo se diz de assinatura; nada se ele não diz o tipo.
    fn own_type(&self, field: &Dictionary) -> Option<bool> {
        let (_, name) = self.document.dereference(field.get(b"FT").ok()?).ok()?;
        name.as_name().ok().map(|name| name == b"Sig")
    }

    fn children(&mut self, parent: &'a Dictionary, key: &[u8], signature: bool, depth: usize) {
        let Some((_, children)) = self.entry(parent, key) else {
            return;
        };
        let Ok(children) = children.as_array() else {
            self.has_gap = true;
            return;
        };
        for child in children {
            if self.is_at_limit(depth) {
                return;
            }
            if let Some(field) = self.first_visit(child) {
                self.field(field, signature, depth);
            }
        }
    }

    /// Um campo e os filhos dele. O tipo do campo (`/FT`) é herdado do pai quando o filho não
    /// o declara (PDF 32000-1 §12.7.3.1); sem ninguém que o declare, pode ser de assinatura.
    fn field(&mut self, field: &'a Dictionary, inherited: bool, depth: usize) {
        let own_type = self.own_type(field);
        let signature = own_type.unwrap_or(inherited);
        if signature && let Some((id, value)) = self.entry(field, b"V") {
            match value.as_dict() {
                Ok(value) if value.has(b"ByteRange") && id.is_none_or(|id| self.visited.insert(id)) => {
                    self.found.push(value);
                }
                Ok(_) => {}
                // O texto de um campo que não diz o tipo é a resposta de alguém; o de um que se
                // diz de assinatura é uma assinatura que se perdeu.
                Err(_) => self.has_gap |= own_type == Some(true),
            }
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
