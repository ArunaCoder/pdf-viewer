//! O leitor do PDF por dentro: acha um objeto pela tabela de referências e o lê só quando ele
//! é pedido, sem nunca montar o documento inteiro na memória.
//!
//! O custo de um PDF não acompanha o tamanho do arquivo: poucos KB comprimidos rendem milhões
//! de objetos, e o mesmo trecho pode ser citado por milhares deles. Por isso tudo o que se lê
//! aqui sai de um orçamento único ([`Budget`]), cada objeto tem tamanho máximo
//! ([`crate::syntax`]) e só ficam guardados a tabela, limitada pelo tamanho do arquivo, e os
//! últimos streams de objetos usados.

use std::borrow::Cow;
use std::cell::{Cell, RefCell};
use std::collections::{HashMap, VecDeque};
use std::ops::Range;
use std::rc::Rc;

use lopdf::{Dictionary, Object, ObjectId};
use memchr::memmem;

use crate::budget::{Budget, Exhausted};
use crate::cipher::{Cipher, StreamCipher};
use crate::decode::{Decoded, decode_structure};
use crate::syntax::{Indirect, Parser, Unparsable, is_whitespace};
use crate::xref::{Place, Table};

/// O trabalho de seguir uma referência, além do que ela manda ler.
const REFERENCE_WORK: usize = 64;

/// Quantas referências em cadeia se seguem até um valor. Um PDF real tem uma.
const MAX_REFERENCE_CHAIN: usize = 16;

/// O teto de um stream que descreve o PDF, descomprimido. Os geradores juntam centenas de
/// objetos em cada stream de objetos, e isso dá algumas centenas de KB; a tabela de
/// referências chega a este tamanho com mais de quatro milhões de objetos.
const MAX_STRUCTURE_BYTES: usize = 32 * 1024 * 1024;

/// Quantos streams de objetos se leem um por causa do outro. O dicionário de um pode citar um
/// valor que está em outro, e a leitura é recursiva: sem teto, a fila deles estoura a pilha. A
/// especificação só prevê o primeiro (PDF 32000-1 §7.5.7).
const MAX_NESTED_CONTAINERS: usize = 8;

/// O teto de objetos num stream de objetos.
const MAX_MEMBERS: usize = 1_000_000;

/// O que se guarda de streams de objetos já descomprimidos, para não os descomprimir de novo
/// a cada objeto.
const MAX_CACHED_BYTES: usize = 64 * 1024 * 1024;

/// O máximo que um byte de Flate rende.
const MAX_EXPANSION: usize = 1032;

/// O objeto não se leu: não existe, está malformado ou passa dos limites.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Lost;

impl From<Exhausted> for Lost {
    fn from(Exhausted: Exhausted) -> Self {
        Self
    }
}

impl From<Unparsable> for Lost {
    fn from(Unparsable: Unparsable) -> Self {
        Self
    }
}

/// O conteúdo de um stream dentro do arquivo: onde está e como se decifra.
pub struct Content {
    pub range: Range<usize>,
    /// Se o fim é um palpite, porque o PDF não diz o tamanho do conteúdo ou diz um maior.
    pub has_guessed_end: bool,
    pub cipher: Option<StreamCipher>,
}

/// Um stream de objetos descomprimido.
pub struct Container {
    bytes: Vec<u8>,
    /// O número de cada objeto e onde ele começa em `bytes`, na ordem dos números. O número
    /// repetido fica na ordem em que veio, e vale o último.
    members: Vec<(u32, usize)>,
}

impl Container {
    fn start_of(&self, number: u32) -> Option<usize> {
        let after = self.members.partition_point(|&(member, _)| member <= number);
        let &(member, start) = self.members.get(after.checked_sub(1)?)?;
        (member == number).then_some(start)
    }

    /// Os números dos objetos que o stream traz.
    pub fn numbers(&self) -> impl Iterator<Item = u32> {
        self.members.iter().map(|&(number, _)| number)
    }

    const fn footprint(&self) -> usize {
        self.bytes.len() + self.members.len() * size_of::<(u32, usize)>()
    }
}

/// Os streams de objetos já lidos. O que não se leu fica como `None`, para não ser tentado
/// de novo a cada objeto que ele deveria ter.
#[derive(Default)]
struct Containers {
    ready: HashMap<u32, Option<Rc<Container>>>,
    order: VecDeque<(u32, usize)>,
    total: usize,
}

impl Containers {
    fn store(&mut self, number: u32, container: Rc<Container>) {
        let footprint = container.footprint();
        self.total += footprint;
        self.order.push_back((number, footprint));
        self.ready.insert(number, Some(container));
        while self.total > MAX_CACHED_BYTES
            && self.order.len() > 1
            && let Some((oldest, footprint)) = self.order.pop_front()
        {
            self.total -= footprint;
            self.ready.remove(&oldest);
        }
    }
}

/// Um PDF aberto para consulta.
pub struct Pdf<'a> {
    pub bytes: &'a [u8],
    pub budget: &'a Budget,
    pub table: Table,
    pub cipher: Option<Cipher>,
    containers: RefCell<Containers>,
    /// Quantos streams de objetos estão sendo lidos agora, um por causa do outro.
    nesting: Cell<usize>,
    has_losses: Cell<bool>,
}

impl<'a> Pdf<'a> {
    /// O arquivo ainda sem tabela de referências: nenhum objeto se acha pelo número.
    pub fn new(bytes: &'a [u8], budget: &'a Budget) -> Self {
        Self {
            bytes,
            budget,
            table: Table::default(),
            cipher: None,
            containers: RefCell::default(),
            nesting: Cell::new(0),
            has_losses: Cell::new(false),
        }
    }

    /// Anota que uma parte do arquivo está danificada, e podia dizer algo que se procura.
    pub fn note_loss(&self) {
        self.has_losses.set(true);
    }

    /// Se a leitura deu com alguma parte danificada.
    pub const fn has_losses(&self) -> bool {
        self.has_losses.get()
    }

    /// O objeto `id`, já decifrado.
    pub fn object(&self, id: ObjectId) -> Result<Indirect, Lost> {
        self.budget.spend(REFERENCE_WORK)?;
        let (number, generation) = id;
        match self.table.place(number).ok_or(Lost)? {
            Place::Free => Err(Lost),
            Place::At(offset) => {
                let mut found = self.object_at(offset)?;
                // A tabela que aponta para outro objeto está errada, e não o objeto.
                if found.id != id {
                    return Err(Lost);
                }
                self.decipher(&mut found)?;
                Ok(found)
            }
            Place::In(container) => {
                let container = self.container(container)?;
                let start = container.start_of(number).filter(|_| generation == 0).ok_or(Lost)?;
                let object = self.parse(&container.bytes, start, Parser::object)?;
                Ok(Indirect {
                    id,
                    object,
                    stream_start: None,
                })
            }
        }
    }

    /// O objeto que está em `offset`, seja qual for, e como está no arquivo: cifrado, se o
    /// documento for.
    pub fn object_at(&self, offset: usize) -> Result<Indirect, Lost> {
        self.parse(self.bytes, offset, Parser::indirect)
    }

    /// Se a tabela diz onde o objeto `id` está, e ele não está lá ou não se lê: perdeu-se, e não
    /// foi apagado.
    pub fn is_damaged(&self, (number, generation): ObjectId) -> bool {
        match self.table.place(number) {
            None | Some(Place::Free) => false,
            Some(Place::At(offset)) => self.object_at(offset).map_or(true, |found| found.id.0 != number),
            Some(Place::In(_)) => generation == 0,
        }
    }

    fn decipher(&self, found: &mut Indirect) -> Result<(), Lost> {
        let Some(cipher) = &self.cipher else { return Ok(()) };
        let is_table = found.stream_start.is_some() && has_type(&found.object, b"XRef");
        if !is_table {
            self.budget.spend(cipher.decipher(found.id, &mut found.object))?;
        }
        Ok(())
    }

    /// Lê de `source`, a partir de `at`, e cobra o trabalho.
    pub fn parse<'s, T>(
        &self,
        source: &'s [u8],
        at: usize,
        read: impl FnOnce(&mut Parser<'s>) -> Result<T, Unparsable>,
    ) -> Result<T, Lost> {
        let mut parser = Parser::new(source, at);
        let parsed = read(&mut parser);
        if parser.is_oversized() {
            self.budget.refuse();
        }
        self.budget.spend(parser.work())?;
        Ok(parsed?)
    }

    /// O valor que `object` é, ou para o qual aponta. A referência para outra referência é
    /// seguida.
    pub fn resolve<'o>(&self, object: &'o Object) -> Result<Cow<'o, Object>, Lost> {
        let mut value = Cow::Borrowed(object);
        for _ in 0..MAX_REFERENCE_CHAIN {
            let Object::Reference(id) = *value else {
                return Ok(value);
            };
            value = Cow::Owned(self.object(id)?.object);
        }
        Err(Lost)
    }

    /// O valor de `key` em `dict`, direto ou pela referência.
    pub fn value<'o>(&self, dict: &'o Dictionary, key: &[u8]) -> Option<Cow<'o, Object>> {
        self.resolve(dict.get(key).ok()?).ok()
    }

    /// O número de `key` em `dict`, se for um que descreve tamanho ou posição.
    pub fn size(&self, dict: &Dictionary, key: &[u8]) -> Option<usize> {
        usize::try_from(self.value(dict, key)?.as_i64().ok()?).ok()
    }

    /// Onde está o conteúdo do stream de dicionário `dict`, que começa em `start`.
    ///
    /// O `/Length` errado é comum, e o que o denuncia é não haver um `endstream` onde ele
    /// diz que o conteúdo acaba.
    pub fn content(&self, id: ObjectId, dict: &Dictionary, start: usize) -> Content {
        let declared = self
            .size(dict, b"Length")
            .and_then(|length| start.checked_add(length))
            .filter(|&end| end <= self.bytes.len());
        let confirmed = declared.filter(|&end| self.is_end_of_stream(end));
        let found = confirmed.or_else(|| self.end_of_stream(start));
        Content {
            range: start..found.or(declared).unwrap_or(self.bytes.len()),
            // O conteúdo que acaba antes do que o PDF diz pode ter um `endstream` dele mesmo.
            has_guessed_end: confirmed.is_none() && (declared.is_none() || found.is_none() || found < declared),
            cipher: self.cipher.as_ref().and_then(|cipher| cipher.of_stream(self, id, dict)),
        }
    }

    /// Se o conteúdo de um stream pode acabar em `end`, pelo que vem depois.
    pub fn is_end_of_stream(&self, end: usize) -> bool {
        let rest = self.bytes.get(end..).unwrap_or_default();
        // Um comentário aqui seria o resto do conteúdo, e não espaço.
        let space = rest.iter().take_while(|&&byte| is_whitespace(byte)).count();
        let rest = rest.get(space..).unwrap_or_default();
        self.budget.spend(space).is_ok() && (rest.starts_with(b"endstream") || rest.starts_with(b"endobj"))
    }

    /// O fim do conteúdo pelo primeiro `endstream`, sem a quebra de linha que o antecede.
    fn end_of_stream(&self, start: usize) -> Option<usize> {
        let rest = self.bytes.get(start..)?;
        let length = memmem::find(rest, b"endstream");
        self.budget.spend(length.unwrap_or(rest.len())).ok()?;
        let content = rest.get(..length?)?;
        let content = content.strip_suffix(b"\n").unwrap_or(content);
        let content = content.strip_suffix(b"\r").unwrap_or(content);
        Some(start + content.len())
    }

    /// Os bytes de um stream que descreve o próprio PDF, sem os filtros dele. O que saiu
    /// danificado vale pelo que se recuperou.
    fn structure(&self, found: &Indirect) -> Result<Decoded, Lost> {
        let dict = found.object.as_dict().map_err(|_| Lost)?;
        let content = self.content(found.id, dict, found.stream_start.ok_or(Lost)?);
        let raw = self.bytes.get(content.range).ok_or(Lost)?;
        if raw.len() > MAX_STRUCTURE_BYTES {
            self.budget.refuse();
            return Err(Lost);
        }
        self.budget.spend(raw.len())?;
        let raw = match content.cipher {
            Some(cipher) => Cow::Owned(cipher.decipher(raw).map_err(|_| Lost)?),
            None => Cow::Borrowed(raw),
        };
        // Quem decodifica não tem como seguir referência.
        let mut filters = Dictionary::new();
        for key in ["Filter", "DecodeParms"] {
            if let Some(value) = self.value(dict, key.as_bytes()) {
                filters.set(key, value.into_owned());
            }
        }
        // O que falhou pode ter trabalhado o máximo em cada filtro.
        let filter_count = filters
            .get(b"Filter")
            .and_then(Object::as_array)
            .map_or(1, |filters| filters.len().max(1));
        let worst = MAX_STRUCTURE_BYTES
            .min(raw.len().saturating_mul(MAX_EXPANSION))
            .saturating_mul(filter_count);
        let decoded = decode_structure(&filters, raw, MAX_STRUCTURE_BYTES);
        self.budget
            .spend(decoded.as_ref().map_or(worst, |decoded| decoded.work))?;
        decoded.map_err(|error| {
            if error.is_too_large() {
                self.budget.refuse();
            }
            Lost
        })
    }

    /// As linhas de uma tabela de referências comprimida, com o dicionário dela.
    pub fn table_stream(&self, offset: usize) -> Result<(Dictionary, Vec<u8>), Lost> {
        let found = self.object_at(offset)?;
        if !has_type(&found.object, b"XRef") {
            return Err(Lost);
        }
        let rows = self.structure(&found)?;
        match found.object {
            // Uma linha errada aponta para o objeto errado, sem nada que o denuncie.
            Object::Dictionary(dict) if !rows.damaged => Ok((dict, rows.bytes)),
            _ => {
                self.note_loss();
                Err(Lost)
            }
        }
    }

    /// O stream de objetos `number`.
    pub fn container(&self, number: u32) -> Result<Rc<Container>, Lost> {
        if let Some(known) = self.containers.borrow().ready.get(&number) {
            return known.clone().ok_or(Lost);
        }
        let nesting = self.nesting.get();
        if nesting >= MAX_NESTED_CONTAINERS {
            self.budget.refuse();
            return Err(Lost);
        }
        // Enquanto se lê, ele não existe: o que o próprio dicionário dele pede não pode estar
        // dentro dele.
        self.containers.borrow_mut().ready.insert(number, None);
        self.nesting.set(nesting + 1);
        let read = self.read_container(number);
        self.nesting.set(nesting);
        if read.is_err() {
            self.note_loss();
        }
        let container = Rc::new(read?);
        self.containers.borrow_mut().store(number, Rc::clone(&container));
        Ok(container)
    }

    fn read_container(&self, number: u32) -> Result<Container, Lost> {
        let Some(Place::At(offset)) = self.table.place(number) else {
            return Err(Lost);
        };
        let mut found = self.object_at(offset)?;
        if found.id.0 != number {
            return Err(Lost);
        }
        self.decipher(&mut found)?;
        let dict = found.object.as_dict().map_err(|_| Lost)?;
        let count = self.size(dict, b"N").ok_or(Lost)?;
        let first = self.size(dict, b"First").ok_or(Lost)?;
        if count > MAX_MEMBERS {
            self.budget.refuse();
        }
        let Decoded { bytes, damaged, .. } = self.structure(&found)?;
        let header = bytes.get(..first).ok_or(Lost)?;
        let mut members = self.parse(header, 0, |parser| {
            let member = |parser: &mut Parser<'_>| Some((parser.number().ok()?, parser.number().ok()?));
            Ok((0..count.min(MAX_MEMBERS))
                .map_while(|_| member(parser))
                .filter_map(|(number, offset)| {
                    let start = first.checked_add(usize::try_from(offset).ok()?)?;
                    Some((u32::try_from(number).ok()?, start))
                })
                .collect::<Vec<_>>())
        })?;
        if damaged || members.len() < count {
            self.note_loss();
        }
        members.sort_by_key(|&(number, _)| number);
        Ok(Container { bytes, members })
    }
}

/// Se `object` é um dicionário que se diz do tipo `name`.
pub fn has_type(object: &Object, name: &[u8]) -> bool {
    object.as_dict().is_ok_and(|dict| dict.has_type(name))
}
