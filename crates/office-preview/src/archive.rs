//! O contêiner ZIP do documento, lido parte a parte com teto do que sai da descompressão.

use std::collections::HashMap;
use std::io::{Cursor, Read as _};

use zip::ZipArchive;
use zip::result::ZipError;

use crate::{Limits, PreviewError};

/// O ZIP aberto e quanto já se descomprimiu dele.
pub struct Archive<'a> {
    zip: ZipArchive<Cursor<&'a [u8]>>,
    /// O nome de cada entrada, pelo mesmo nome em minúsculas.
    names: HashMap<String, String>,
    max_part_bytes: u64,
    /// O que ainda se pode descomprimir, somando todas as partes.
    budget: u64,
    max_total_bytes: u64,
}

impl<'a> Archive<'a> {
    /// Abre o diretório central do ZIP, sem descomprimir nada.
    pub fn open(bytes: &'a [u8], limits: &Limits) -> Result<Self, PreviewError> {
        let zip = ZipArchive::new(Cursor::new(bytes)).map_err(PreviewError::Archive)?;
        if zip.len() > limits.max_entries {
            return Err(PreviewError::TooLarge {
                what: "the number of archive entries",
                limit: u64::try_from(limits.max_entries).unwrap_or(u64::MAX),
            });
        }
        // O nome que nem a página de código do ZIP decodifica não é de parte nenhuma que a
        // prévia procure.
        let names = zip
            .file_names()
            .filter_map(Result::ok)
            .map(|name| (name.to_ascii_lowercase(), name.into_owned()))
            .collect();
        Ok(Self {
            zip,
            names,
            max_part_bytes: limits.max_part_bytes,
            budget: limits.max_total_bytes,
            max_total_bytes: limits.max_total_bytes,
        })
    }

    /// Quantos bytes já saíram da descompressão, até o teto da soma.
    pub const fn inflated(&self) -> u64 {
        self.max_total_bytes.saturating_sub(self.budget)
    }

    /// Os nomes das entradas, em minúsculas.
    pub fn lowercase_names(&self) -> impl Iterator<Item = &str> {
        self.names.keys().map(String::as_str)
    }

    /// Os bytes da parte `name`, com no máximo `cap` bytes; `None` se a parte não existe.
    ///
    /// O nome é comparado sem distinguir caixa quando não há entrada exata: o nome de parte
    /// do OOXML não distingue (ECMA-376 parte 2, §9.1.1), e há produtor que grava
    /// `Word/Document.xml`.
    pub fn read(&mut self, name: &str, cap: u64) -> Result<Option<Vec<u8>>, PreviewError> {
        let Some(actual) = self.resolve(name) else {
            return Ok(None);
        };
        let cap = cap.min(self.max_part_bytes);
        if self.budget == 0 {
            return Err(self.too_large_document());
        }
        let mut file = self.zip.by_name(&actual).map_err(PreviewError::Archive)?;
        // O tamanho declarado é do autor; vale só para recusar cedo. Quem garante o teto é o
        // `take`, sobre o que a descompressão de fato produz.
        if file.size() > cap {
            return Err(too_large_part(cap));
        }
        let mut bytes = Vec::new();
        let outcome = file
            .by_ref()
            .take(cap.min(self.budget).saturating_add(1))
            .read_to_end(&mut bytes);
        drop(file);
        // O que se descomprimiu conta mesmo quando a parte é recusada: o trabalho já foi
        // feito, e um pacote com milhares de partes acima do teto o repetiria em cada uma.
        let read = u64::try_from(bytes.len()).unwrap_or(u64::MAX);
        let left = self.budget.checked_sub(read);
        self.budget = left.unwrap_or(0);
        outcome.map_err(|error| PreviewError::Archive(ZipError::Io(error)))?;
        if read > cap {
            return Err(too_large_part(cap));
        }
        if left.is_none() {
            return Err(self.too_large_document());
        }
        Ok(Some(bytes))
    }

    const fn too_large_document(&self) -> PreviewError {
        PreviewError::TooLarge {
            what: "the decompressed size of the document",
            limit: self.max_total_bytes,
        }
    }

    /// O texto da parte `name`, que é XML em UTF-8 ou UTF-16; `None` se a parte não existe.
    pub fn read_text(&mut self, name: &str) -> Result<Option<String>, PreviewError> {
        let Some(bytes) = self.read(name, u64::MAX)? else {
            return Ok(None);
        };
        let text = decode(bytes).ok_or_else(|| {
            let kind = std::io::ErrorKind::InvalidData;
            let error = std::io::Error::new(kind, "the part is neither UTF-8 nor UTF-16");
            PreviewError::Archive(ZipError::Io(error))
        })?;
        Ok(Some(text.strip_prefix('\u{feff}').map(str::to_owned).unwrap_or(text)))
    }

    fn resolve(&self, name: &str) -> Option<String> {
        if self.zip.index_for_name(name).is_some() {
            return Some(name.to_owned());
        }
        self.names.get(&name.to_ascii_lowercase()).cloned()
    }
}

/// O texto dos bytes: UTF-16 quando a marca de ordem do começo diz, UTF-8 sem ela — as duas
/// codificações que o OOXML e o ODF aceitam.
fn decode(bytes: Vec<u8>) -> Option<String> {
    let read_unit: fn([u8; 2]) -> u16 = match bytes.get(..2) {
        Some([0xFF, 0xFE]) => u16::from_le_bytes,
        Some([0xFE, 0xFF]) => u16::from_be_bytes,
        _ => return String::from_utf8(bytes).ok(),
    };
    let units = bytes
        .chunks_exact(2)
        .filter_map(|pair| <[u8; 2]>::try_from(pair).ok())
        .map(read_unit);
    char::decode_utf16(units).collect::<Result<String, _>>().ok()
}

const fn too_large_part(limit: u64) -> PreviewError {
    PreviewError::TooLarge {
        what: "a part of the document",
        limit,
    }
}

/// O caminho de `target` relativo à pasta `base`, como o OOXML e o ODF citam as partes
/// (`media/image1.png` a partir de `word`, `../media/x.png`, `/word/x.png`).
///
/// O resultado é só um nome a procurar dentro do ZIP — nunca vira caminho em disco —, e um
/// `..` que tentasse subir acima da raiz simplesmente para nela.
pub fn resolve_path(base: &str, target: &str) -> String {
    let joined = target
        .strip_prefix('/')
        .map_or_else(|| format!("{base}/{target}"), str::to_owned);
    let mut parts: Vec<&str> = Vec::new();
    for segment in joined.split('/') {
        match segment {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other),
        }
    }
    parts.join("/")
}

/// A pasta de uma parte (`word` de `word/document.xml`); vazia na raiz.
pub fn parent_dir(part: &str) -> &str {
    part.rsplit_once('/').map_or("", |(dir, _)| dir)
}
