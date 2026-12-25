//! A prévia de leitura de um documento de texto anexado: `.docx` e `.odt`.
//!
//! O documento vira uma lista de blocos com tipo ([`Preview`]) — parágrafo, título, item de
//! lista, tabela, caixa de texto, nota, texto com negrito e itálico, imagem — que o app
//! desenha sem interpretar nada do arquivo. A prévia é para **ler** o conteúdo: paginação,
//! fonte e cor ficam de fora.
//!
//! # O que se lê é o que está escrito
//!
//! O documento típico é uma minuta ou um contrato, e quem lê cita pela prévia. Por isso:
//!
//! - **Nada some calado.** O que a prévia não mostra é contado por tipo ([`Notes::omitted`])
//!   e, quando tem lugar no texto, deixa ali a marca ([`Inline::Omitted`]).
//! - **Número de cláusula não se inventa.** O contador é calculado pela regra do formato; no
//!   caso em que a regra e os editores divergem, ou em que falta uma parte do documento, o
//!   item sai com [`Marker::Unknown`] em vez de um palpite.
//! - **Revisão aparece inteira.** O texto incluído e o excluído vêm com marca, e a numeração
//!   é a do texto com todas as alterações aceitas.
//!
//! # O documento é entrada hostil
//!
//! Ele veio dentro de um PDF de qualquer origem, e cada régua daqui existe porque um arquivo
//! construído para isso a ultrapassaria ([`Limits`]):
//!
//! - **Tipo.** Extensão e MIME são do autor. O formato é decidido pelo conteúdo: a
//!   assinatura ZIP, e dentro dela a parte principal do Word (`.docx`) ou o `mimetype` do
//!   `OpenDocument` (`.odt`). O que não for nenhum dos dois é recusado.
//! - **Bomba de ZIP.** Cada parte é lida com teto do que **sai** da descompressão — o tamanho
//!   declarado no ZIP também é do autor —, e a soma das partes lidas tem outro teto.
//! - **XML.** DTD é recusada, então não há entidade externa nem expansão em cadeia; o número
//!   de nós, o de atributos e o aninhamento têm teto — medido antes do leitor de XML, que
//!   desce a pilha de chamadas por nível —, e a travessia tem profundidade máxima.
//! - **Repetição.** O que o formato manda repetir — linha e coluna de tabela, molde do
//!   marcador, imagem citada muitas vezes — gasta os mesmos tetos a cada cópia: a prévia
//!   nunca cresce muito além do que o arquivo de fato contém.
//! - **Conteúdo ativo.** Nada executa: macro só vira aviso ([`Notes::has_macros`]), objeto
//!   embutido e campo só valem o texto que já mostram, e referência externa (imagem
//!   vinculada, modelo) nunca é buscada.
//! - **Imagem.** Só entra a de formato que o navegador desenha sem script — PNG, JPEG, GIF,
//!   BMP, WebP —, conferido pela assinatura dos bytes ([`ImageType::sniff`]).
//!
//! O crate não conhece o Tauri nem o disco: recebe os bytes do anexo e devolve a prévia.

mod archive;
mod docx;
mod error;
mod model;
mod numbering;
mod odt;
mod sink;
mod symbols;
mod xml;

pub use error::PreviewError;
pub use model::{
    Align, Block, Cell, Footnote, FootnoteKind, Format, Image, ImageType, Inline, Marker, MarkerGap, Marks, Notes,
    Omission, PageRegion, PageScope, Paragraph, Preview, Role, Row, Table,
};

use archive::Archive;

/// A assinatura do arquivo composto OLE: o `.docx` cifrado com senha e o `.doc` antigo.
const OLE_SIGNATURE: &[u8] = b"\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1";

/// A assinatura de um arquivo ZIP que começa por uma entrada.
const ZIP_SIGNATURE: &[u8] = b"PK\x03\x04";

/// Os tetos da leitura.
///
/// O padrão cabe com folga num contrato com dezenas de páginas e imagens. O documento que
/// passa deles não é recusado se o excesso é de texto, de blocos ou de células — a prévia
/// sai cortada ([`Notes::truncated`]) —, mas é recusado se é de bytes ou de XML.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    /// Quantas entradas o ZIP pode ter.
    pub max_entries: usize,
    /// Quantos bytes uma parte pode render ao descomprimir.
    pub max_part_bytes: u64,
    /// Quantos bytes todas as partes lidas podem render, somadas.
    pub max_total_bytes: u64,
    /// Quantos nós o XML de uma parte pode ter, e também quantos atributos.
    pub max_xml_nodes: u32,
    /// Quantas comparações os atributos e namespaces de uma parte podem custar ao leitor de
    /// XML, que compara os de cada elemento dois a dois.
    pub max_xml_work: usize,
    /// Quantos níveis de elemento o XML de uma parte pode aninhar. O leitor de XML gasta
    /// pilha por nível; o teto fica muito acima do que um editor grava (poucas dezenas).
    pub max_xml_depth: usize,
    /// Quantos níveis de aninhamento a travessia desce (tabela dentro de tabela, campo
    /// dentro de campo); o que está abaixo fica de fora.
    pub max_depth: usize,
    /// Quantos blocos (parágrafos, tabelas, linhas de tabela, caixas) a prévia carrega.
    pub max_blocks: usize,
    /// Quantas células de tabela a prévia carrega.
    pub max_cells: usize,
    /// Quantos trechos, quebras, imagens e chamadas de nota os parágrafos somam.
    pub max_inlines: usize,
    /// Quantos caracteres de texto a prévia carrega, contando os marcadores de lista.
    pub max_text_chars: usize,
    /// Quantos caracteres um marcador de lista pode ter.
    pub max_marker_chars: usize,
    /// Quantos cabeçalhos e rodapés distintos a prévia lê.
    pub max_page_regions: usize,
    /// Quantas imagens a prévia carrega.
    pub max_images: usize,
    /// Quantas vezes, somando todas, as imagens carregadas podem ser citadas.
    pub max_image_uses: usize,
    /// O tamanho máximo de uma imagem; a maior fica de fora da prévia.
    pub max_image_bytes: u64,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            max_entries: 5_000,
            max_part_bytes: 32 * 1024 * 1024,
            max_total_bytes: 64 * 1024 * 1024,
            max_xml_nodes: 2_000_000,
            max_xml_work: 100_000_000,
            max_xml_depth: 256,
            max_depth: 64,
            max_blocks: 50_000,
            max_cells: 50_000,
            max_inlines: 300_000,
            max_text_chars: 2_000_000,
            max_marker_chars: 255,
            max_page_regions: 24,
            max_images: 100,
            max_image_uses: 1_000,
            max_image_bytes: 8 * 1024 * 1024,
        }
    }
}

/// A prévia do documento em `bytes`, com o formato decidido pelo conteúdo.
///
/// # Errors
///
/// [`PreviewError::Encrypted`] para o arquivo cifrado (ou no formato binário antigo),
/// [`PreviewError::NotADocument`] para o que não é `.docx` nem `.odt`,
/// [`PreviewError::TooLarge`] quando um teto de bytes ou de entradas é ultrapassado, e os
/// erros de estrutura do ZIP e do XML.
pub fn read(bytes: &[u8], limits: &Limits) -> Result<Preview, PreviewError> {
    read_measured(bytes, limits).0
}

/// O mesmo que [`read`], e quantos bytes saíram da descompressão — também na leitura que
/// falhou, para quem lê muitos documentos com um teto para a soma deles.
pub fn read_measured(bytes: &[u8], limits: &Limits) -> (Result<Preview, PreviewError>, u64) {
    if bytes.starts_with(OLE_SIGNATURE) {
        return (Err(PreviewError::Encrypted), 0);
    }
    if !bytes.starts_with(ZIP_SIGNATURE) {
        return (Err(PreviewError::NotADocument), 0);
    }
    let mut archive = match Archive::open(bytes, limits) {
        Ok(archive) => archive,
        Err(error) => return (Err(error), 0),
    };
    let preview = odt::is_odt(&mut archive).and_then(|is_odt| {
        if is_odt {
            odt::read(&mut archive, limits)
        } else {
            docx::read(&mut archive, limits)
        }
    });
    (preview, archive.inflated())
}

#[cfg(test)]
mod tests;
