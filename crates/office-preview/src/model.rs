//! A prévia montada: blocos com tipo, sem nada do arquivo que precise ser interpretado.

use std::collections::BTreeMap;

/// O formato de onde a prévia saiu.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Format {
    /// Word (`WordprocessingML`, ECMA-376).
    Docx,
    /// `OpenDocument` Texto (ISO/IEC 26300).
    Odt,
}

/// O documento pronto para desenhar.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Preview {
    /// O formato reconhecido pelo conteúdo.
    pub format: Format,
    /// Os cabeçalhos de página que o documento usa, sem repetição.
    pub headers: Vec<PageRegion>,
    /// O corpo do documento, em ordem.
    pub blocks: Vec<Block>,
    /// Os rodapés de página que o documento usa, sem repetição.
    pub footers: Vec<PageRegion>,
    /// As notas de rodapé e de fim, na ordem das chamadas ([`Inline::Note`]).
    pub footnotes: Vec<Footnote>,
    /// As imagens que os blocos citam por posição ([`Inline::Image`]).
    pub images: Vec<Image>,
    /// O que ficou de fora ou merece aviso.
    pub notes: Notes,
}

/// Um cabeçalho ou rodapé de página.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PageRegion {
    /// Em que páginas ele aparece.
    pub scope: PageScope,
    /// O conteúdo.
    pub blocks: Vec<Block>,
}

/// As páginas em que um cabeçalho ou rodapé aparece.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum PageScope {
    /// Todas as que não têm um próprio.
    All,
    /// A primeira da seção.
    First,
    /// As pares.
    Even,
}

/// Uma nota de rodapé ou de fim.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Footnote {
    /// Onde o documento a imprime.
    pub kind: FootnoteKind,
    /// O número ou símbolo da chamada; `None` quando não dá para calculá-lo com certeza.
    pub label: Option<String>,
    /// O texto da nota; vazio quando ele não pôde ser lido.
    pub blocks: Vec<Block>,
}

/// O lugar da nota no documento impresso.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum FootnoteKind {
    /// No pé da página.
    Footnote,
    /// No fim do documento ou da seção.
    Endnote,
}

/// Um bloco do corpo.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Block {
    /// Um parágrafo, título ou item de lista.
    Paragraph(Paragraph),
    /// Uma tabela.
    Table(Table),
    /// Uma caixa de texto, posta logo depois do parágrafo que a ancora.
    TextBox(Vec<Self>),
}

/// Um parágrafo e o papel dele no documento.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Paragraph {
    /// Corpo, título ou item de lista.
    pub role: Role,
    /// O marcador do item de lista ou do título numerado.
    pub marker: Option<Marker>,
    /// O alinhamento declarado no próprio parágrafo ou no estilo dele.
    pub align: Align,
    /// O conteúdo.
    pub inlines: Vec<Inline>,
}

/// O que vem antes do texto de um item numerado ou marcado.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Marker {
    /// O marcador já formatado (`1.`, `a)`, `•`).
    Label {
        /// O marcador.
        text: String,
        /// O que o separa do texto.
        gap: MarkerGap,
    },
    /// O autor numerou o parágrafo, mas o número não pôde ser calculado com certeza. Quem
    /// desenha diz isso no lugar dele: um número inventado seria citado como verdadeiro.
    Unknown,
}

/// O que separa o marcador do texto.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum MarkerGap {
    /// Uma tabulação: o texto começa num recuo próprio.
    #[default]
    Tab,
    /// Um espaço.
    Space,
    /// Nada: `1` seguido de `.1` se lê `1.1`.
    None,
}

/// O papel de um parágrafo.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Role {
    /// Texto corrido.
    Body,
    /// Um título, de nível 1 a 6.
    Heading(u8),
    /// Um item de lista, com o nível de aninhamento a partir de 0.
    ListItem(u8),
}

/// O alinhamento horizontal de um parágrafo.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum Align {
    /// O começo da linha — a esquerda, no português.
    #[default]
    Start,
    /// Centralizado.
    Center,
    /// O fim da linha.
    End,
    /// Justificado.
    Justify,
}

/// Um pedaço do conteúdo de um parágrafo.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Inline {
    /// Texto com as marcas dele. Tabulação chega como `\t`.
    Text {
        /// O texto.
        text: String,
        /// Negrito, itálico, sublinhado, tachado…
        marks: Marks,
    },
    /// Quebra de linha dentro do parágrafo.
    Break,
    /// A imagem de posição dada em [`Preview::images`].
    Image(usize),
    /// A chamada da nota de posição dada em [`Preview::footnotes`].
    Note(usize),
    /// O número da página, num cabeçalho ou rodapé: a prévia não tem páginas.
    PageNumber,
    /// O total de páginas, num cabeçalho ou rodapé.
    PageCount,
    /// O endereço do link que acabou aqui, quando o texto dele não o diz: quem lê a prévia
    /// não tem onde passar o mouse para saber aonde o "clique aqui" leva.
    LinkTarget(String),
    /// O lugar de algo que a prévia não mostra.
    Omitted(Omission),
}

/// O que a prévia pode deixar de fora.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Omission {
    /// Um número de lista que não pôde ser calculado com certeza.
    Number,
    /// Uma imagem: vinculada fora do arquivo, de formato que o navegador não desenha,
    /// ilegível ou acima do teto.
    Image,
    /// Um gráfico, uma forma ou outro desenho sem texto.
    Drawing,
    /// Um objeto de outro programa embutido no documento.
    Object,
    /// Uma equação.
    Equation,
    /// Um símbolo de fonte especial sem equivalente conhecido.
    Symbol,
    /// Um campo que o editor calcula ao abrir e que não traz o valor salvo.
    Field,
    /// Conteúdo importado de outro arquivo.
    Import,
    /// O texto de uma nota que não pôde ser lido.
    NoteText,
    /// Um cabeçalho ou rodapé que não pôde ser lido.
    PageRegion,
    /// Um comentário de revisão.
    Comment,
    /// Texto que o autor ocultou.
    HiddenText,
    /// A parte dos estilos: sem ela, título e numeração que vêm de estilo se perdem.
    Styles,
}

/// As marcas de um trecho de texto, como conjunto.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash)]
pub struct Marks(u16);

impl Marks {
    /// Negrito.
    pub const BOLD: Self = Self(1);
    /// Itálico.
    pub const ITALIC: Self = Self(1 << 1);
    /// Sublinhado.
    pub const UNDERLINE: Self = Self(1 << 2);
    /// Tachado.
    pub const STRIKE: Self = Self(1 << 3);
    /// Sobrescrito.
    pub const SUPERSCRIPT: Self = Self(1 << 4);
    /// Subscrito.
    pub const SUBSCRIPT: Self = Self(1 << 5);
    /// Exibido em maiúsculas, embora o texto guarde a caixa original.
    pub const CAPS: Self = Self(1 << 6);
    /// Incluído numa revisão ainda não aceita.
    pub const INSERTED: Self = Self(1 << 7);
    /// Excluído numa revisão ainda não aceita.
    pub const DELETED: Self = Self(1 << 8);

    /// Se todas as marcas de `other` estão aqui.
    #[must_use]
    pub const fn contains(self, other: Self) -> bool {
        self.0 & other.0 == other.0
    }

    /// Este conjunto com `mark` ligada (`on`) ou desligada.
    #[must_use]
    pub const fn with(self, mark: Self, on: bool) -> Self {
        if on {
            Self(self.0 | mark.0)
        } else {
            Self(self.0 & !mark.0)
        }
    }
}

/// Uma tabela, linha a linha.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Table {
    /// As linhas.
    pub rows: Vec<Row>,
}

/// Uma linha de tabela.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Row {
    /// As células, sem as que outra célula mesclada cobre.
    pub cells: Vec<Cell>,
}

/// Uma célula de tabela.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Cell {
    /// Quantas colunas a célula ocupa.
    pub col_span: u32,
    /// Quantas linhas a célula ocupa.
    pub row_span: u32,
    /// O conteúdo.
    pub blocks: Vec<Block>,
}

/// Uma imagem do documento, com o tipo conferido pelos bytes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Image {
    /// O formato reconhecido pela assinatura.
    pub kind: ImageType,
    /// Os bytes.
    pub bytes: Vec<u8>,
}

/// Os formatos de imagem que entram na prévia: os que o navegador desenha sem executar
/// nada. SVG fica de fora por ser documento, não imagem; EMF e WMF, por o navegador não os
/// desenhar.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImageType {
    /// PNG.
    Png,
    /// JPEG.
    Jpeg,
    /// GIF.
    Gif,
    /// BMP.
    Bmp,
    /// WebP.
    Webp,
}

impl ImageType {
    /// O formato dos bytes, pela assinatura; `None` para o que não é um dos aceitos.
    #[must_use]
    pub fn sniff(bytes: &[u8]) -> Option<Self> {
        if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
            Some(Self::Png)
        } else if bytes.starts_with(b"\xFF\xD8\xFF") {
            Some(Self::Jpeg)
        } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
            Some(Self::Gif)
        } else if bytes.starts_with(b"BM") {
            Some(Self::Bmp)
        } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP".as_slice()) {
            Some(Self::Webp)
        } else {
            None
        }
    }

    /// O MIME do formato.
    #[must_use]
    pub const fn mime_type(self) -> &'static str {
        match self {
            Self::Png => "image/png",
            Self::Jpeg => "image/jpeg",
            Self::Gif => "image/gif",
            Self::Bmp => "image/bmp",
            Self::Webp => "image/webp",
        }
    }
}

/// O que a prévia deixou de fora, ou o que o usuário precisa saber do arquivo.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Notes {
    /// O documento carrega macros. Elas nunca são executadas aqui, mas o aviso importa a
    /// quem for abrir o arquivo no Word ou no `LibreOffice`.
    pub has_macros: bool,
    /// O documento tem inclusões ou exclusões de revisão ainda não aceitas. As duas são
    /// mostradas, com marca; a numeração é a do texto com todas elas aceitas.
    pub tracked_changes: bool,
    /// Quantas vezes cada coisa ficou de fora.
    pub omitted: BTreeMap<Omission, u32>,
    /// O documento passou de um teto de texto, de blocos ou de profundidade, e parte dele
    /// não é mostrada.
    pub truncated: bool,
}
