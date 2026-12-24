//! Os arquivos anexados a um PDF: onde moram, como se leem e como se extraem com segurança.
//!
//! Um PDF carrega arquivos de três jeitos, e o índice lê os três ([`AttachmentIndex`]):
//!
//! - a **árvore de nomes** `/Names /EmbeddedFiles` do catálogo — o painel de anexos que todo
//!   leitor mostra (PDF 32000-1 §7.7.4 e §7.11.4);
//! - a lista `/AF` de **arquivos associados**, do catálogo e de cada página — o lugar das
//!   faturas PDF/A-3 (`ZUGFeRD`, `Factur-X`) e do PDF 2.0 (ISO 32000-2 §14.13);
//! - as **anotações** `/FileAttachment` das páginas, o clipe de papel desenhado sobre o
//!   conteúdo (PDF 32000-1 §12.5.6.15).
//!
//! O mesmo arquivo pode ser citado por mais de um caminho — a fatura PDF/A-3 aparece na
//! árvore **e** no `/AF`. A identidade de um anexo é o stream que guarda os bytes dele mais
//! o nome, e cada par é listado uma vez só, na primeira origem em que aparece.
//!
//! # O que não se leu é dito
//!
//! Um PDF real pode estar danificado, e calar a falha faria o app afirmar o que não sabe. A
//! lista que ficou pela metade se declara ([`AttachmentIndex::is_incomplete`]), o arquivo que
//! o PDF cita e não tem aparece à parte ([`AttachmentIndex::unreadable`]), e o conteúdo que
//! saiu cortado leva o veredito [`Integrity::Damaged`].
//!
//! # O PDF é entrada hostil
//!
//! O arquivo vem de qualquer lugar, e cada limite daqui existe porque um PDF construído para
//! isso o ultrapassaria:
//!
//! - **Custo desproporcional.** Poucos KB rendem GB de dados e milhões de objetos, e o mesmo
//!   trecho do arquivo pode ser citado por milhares deles. A leitura da estrutura não monta o
//!   documento: segue só o que leva aos anexos, um objeto por vez, com um orçamento de
//!   trabalho e um teto de memória que dependem do tamanho do arquivo. Quando acabam, vale o
//!   que se leu, e a lista se declara incompleta.
//! - **Bomba de descompressão.** Um stream de poucos KB pode inflar para dezenas de GB. A
//!   leitura limita os que descrevem o PDF e a extração limita o anexo ([`ExtractLimits`]),
//!   enquanto ele é descomprimido e a cada filtro.
//! - **Ciclos.** A árvore de nomes é um grafo de referências, e nada impede um nó de apontar
//!   para o próprio ancestral: a travessia guarda os nós visitados e tem profundidade máxima.
//! - **Citações repetidas.** O mesmo texto pode ser citado por milhares de anexos, e na lista
//!   cada um leva uma cópia. Cada texto é cortado ao ser lido, e tudo o que o índice copia
//!   sai de um orçamento só, proporcional ao arquivo ([`INDEX_SLACK_BYTES`]); quando ele
//!   acaba, a lista fica com o que já tem e se declara incompleta.
//! - **Nome de arquivo.** O nome do anexo é texto livre do autor do PDF — `..\..\x.exe`,
//!   `CON`, caracteres de controle. Ele é exibido limpo e, antes de virar caminho em disco,
//!   passa por [`file_name::safe_file_name`].
//! - **Tipo de arquivo.** Um anexo `.exe` ou `.js` não se abre com dois cliques, e um `.html`
//!   ou um `.zip` só depois de o usuário confirmar: [`kind::open_verdict`] é a régua que o
//!   app aplica antes de entregar o arquivo ao sistema, sobre o nome que vai ao disco.
//!
//! Além dos anexos, o crate lê as **assinaturas digitais** que o documento declara
//! ([`signatures`]), pela mesma carga e com as mesmas réguas.
//!
//! O crate não conhece o Tauri nem o disco: recebe bytes e devolve bytes. O que fazer com
//! eles — salvar, abrir, exibir — é do app.

pub mod date;
pub mod file_name;
pub mod kind;
pub mod signatures;

mod budget;
mod cipher;
mod collect;
mod decode;
mod error;
mod filespec;
mod index;
mod load;
mod pages;
mod pdf;
mod portfolio;
mod reader;
mod seal;
mod syntax;
mod text;
mod xref;

pub use error::{ExtractError, OpenError};
pub use index::{
    Attachment, AttachmentId, AttachmentIndex, ExtractLimits, Extracted, INDEX_SLACK_BYTES, Integrity, Origin,
    Presentation, Unreadable, UnreadableReason,
};
pub use text::clean as clean_text;
