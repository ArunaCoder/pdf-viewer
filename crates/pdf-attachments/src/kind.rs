//! Que tipo de arquivo é um anexo: o que o visualizador consegue mostrar e o que não se
//! entrega ao sistema para abrir.
//!
//! O tipo declarado no PDF (`/Subtype` do stream, um MIME) e a extensão do nome são ambos
//! do autor do PDF, e nenhum dos dois prova o conteúdo. Para **exibir** ([`classify`]), isso
//! basta: a prévia de imagem e de texto acontece dentro do webview, sem executar nada, e um
//! tipo mentiroso só rende uma prévia quebrada. A prévia de documento (`.docx`, `.odt`)
//! também não confia no tipo: o leitor dela (`office_preview`) decide o formato pelo
//! conteúdo e recusa o resto. Para **abrir como PDF**, o app confere a assinatura dos bytes
//! ([`looks_like_pdf`]).
//!
//! Para **abrir com o programa padrão**, a régua é a extensão ([`open_verdict`]), porque é
//! ela — e não o MIME — que o Windows usa para escolher o programa. O veredito tem três
//! níveis: o que executa código nunca é entregue ao sistema, o que costuma carregar código
//! ou esconder outros arquivos só é entregue depois que o usuário confirma, e o resto abre.

use crate::file_name::SafeFileName;

/// Como o visualizador apresenta um anexo.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileKind {
    /// Um PDF: abre numa aba nova do próprio visualizador.
    Pdf,
    /// Uma imagem que o webview desenha.
    Image(ImageFormat),
    /// Texto legível, exibido como texto puro.
    Text,
    /// Um documento de texto (`.docx`, `.odt`), exibido pela prévia de leitura.
    Document,
    /// Sem prévia: só salvar ou abrir com o programa padrão.
    Other,
}

/// Os formatos de imagem que o webview desenha. TIFF e HEIC ficam de fora de propósito: o
/// motor do Windows não os decodifica, e a prévia seria uma imagem quebrada.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImageFormat {
    /// PNG.
    Png,
    /// JPEG.
    Jpeg,
    /// GIF.
    Gif,
    /// WebP.
    Webp,
    /// Bitmap do Windows.
    Bmp,
    /// Ícone do Windows.
    Ico,
    /// AVIF.
    Avif,
    /// SVG, que o webview só desenha se o tipo for informado.
    Svg,
}

impl ImageFormat {
    /// O MIME canônico do formato, que é o que o webview entende — e não o que o PDF
    /// declara, que pode faltar ou ser um apelido.
    #[must_use]
    pub const fn mime(self) -> &'static str {
        match self {
            Self::Png => "image/png",
            Self::Jpeg => "image/jpeg",
            Self::Gif => "image/gif",
            Self::Webp => "image/webp",
            Self::Bmp => "image/bmp",
            Self::Ico => "image/x-icon",
            Self::Avif => "image/avif",
            Self::Svg => "image/svg+xml",
        }
    }
}

/// O que o app faz quando o usuário pede para abrir o anexo com o programa padrão.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OpenVerdict {
    /// Executa código, ou configura o sistema, só de ser aberto: nunca é entregue.
    Blocked,
    /// Abre só depois que o usuário confirma, sabendo o nome e o tipo.
    Confirm(Risk),
    /// Abre direto.
    Free,
}

/// Por que um tipo de arquivo pede confirmação.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Risk {
    /// Página da web ou desenho com script: o navegador a executa ao abrir.
    WebPage,
    /// Compactado: o tipo do que vem dentro não se sabe daqui.
    Archive,
    /// Documento do Office nos formatos antigos, que podem carregar macro sem que a extensão
    /// o diga.
    Office,
}

/// Programas, instaladores, bibliotecas e pacotes: executam, ou instalam o que executa.
const PROGRAM_EXTENSIONS: &[&str] = &[
    "apk",
    "app",
    "appimage",
    "application",
    "appref-ms",
    "appinstaller",
    "appx",
    "appxbundle",
    "bgi",
    "chm",
    "cnt",
    "com",
    "cpl",
    "crx",
    "deb",
    "dll",
    "drv",
    "efi",
    "exe",
    "gadget",
    "hlp",
    "hpj",
    "jar",
    "jnlp",
    "msi",
    "msix",
    "msixbundle",
    "msp",
    "mst",
    "msu",
    "ocx",
    "ops",
    "pif",
    "pkg",
    "plg",
    "prg",
    "rpm",
    "scr",
    "sfx",
    "sys",
    "vsto",
    "vsw",
    "xbap",
    "xpi",
];

/// Scripts e o que os interpretadores do Windows, ou os instalados por fora, executam.
const SCRIPT_EXTENSIONS: &[&str] = &[
    "ahk", "asp", "aspx", "au3", "bas", "bash", "bat", "cdxml", "cmd", "command", "csh", "fxp", "hta", "htc", "its",
    "js", "jse", "ksh", "msh", "msh1", "msh1xml", "msh2", "msh2xml", "mshxml", "osd", "php", "pl", "ps1", "ps1xml",
    "ps2", "ps2xml", "psc1", "psc2", "psd1", "psdm1", "psm1", "pssc", "py", "pyc", "pyo", "pyw", "pyz", "pyzw", "rb",
    "run", "sct", "sh", "shb", "shs", "vb", "vbe", "vbp", "vbs", "vsmacros", "ws", "wsc", "wsf", "wsh",
];

/// Atalhos, conexões, certificados e arquivos de configuração: ao abrir, mudam o sistema,
/// ligam a outro computador ou levam a um programa. O `mht` está aqui, e não com as páginas
/// da web, porque traz os scripts dentro e abre no motor antigo do Internet Explorer.
const SYSTEM_EXTENSIONS: &[&str] = &[
    "appcontent-ms",
    "asx",
    "cer",
    "crt",
    "der",
    "deskthemepack",
    "desktop",
    "diagcab",
    "diagpkg",
    "grp",
    "inf",
    "ins",
    "isp",
    "library-ms",
    "lnk",
    "mcf",
    "mht",
    "mhtml",
    "msc",
    "pcd",
    "prf",
    "printerexport",
    "rdp",
    "reg",
    "scf",
    "search-ms",
    "searchconnector-ms",
    "settingcontent-ms",
    "theme",
    "themepack",
    "tmp",
    "url",
    "webpnp",
    "website",
    "wsb",
    "xnk",
];

/// Office cujo formato existe para levar macro, bancos do Access, suplementos, consultas de
/// dados e anotações com anexos: o código, ou a conexão, faz parte do arquivo.
const OFFICE_CODE_EXTENSIONS: &[&str] = &[
    "accda", "accdb", "accde", "accdr", "ade", "adp", "docm", "dotm", "dqy", "iqy", "mad", "maf", "mag", "mam", "maq",
    "mar", "mas", "mat", "mau", "mav", "maw", "mda", "mdb", "mde", "mdt", "mdw", "mdz", "odc", "one", "onepkg", "oqy",
    "potm", "ppa", "ppam", "ppsm", "pptm", "pst", "rqy", "sldm", "slk", "udl", "vsdm", "vssm", "vstm", "wll", "xla",
    "xlam", "xll", "xlm", "xlsb", "xlsm", "xltm",
];

/// Imagens de disco: o Windows as monta como unidade, com o que houver dentro.
const DISK_IMAGE_EXTENSIONS: &[&str] = &[
    "dmg", "ima", "img", "iso", "nrg", "udf", "vdi", "vfd", "vhd", "vhdx", "vmdk", "wim",
];

const WEB_PAGE_EXTENSIONS: &[&str] = &["htm", "html", "shtml", "svg", "svgz", "xht", "xhtml"];

const ARCHIVE_EXTENSIONS: &[&str] = &[
    "7z", "ace", "arj", "br", "bz", "bz2", "cab", "gz", "lha", "lz", "lz4", "lzh", "lzma", "rar", "tar", "taz", "tbz",
    "tbz2", "tgz", "txz", "tzst", "xz", "z", "zip", "zipx", "zst",
];

/// O Office antigo, que guarda macro sem que a extensão o diga.
const OFFICE_EXTENSIONS: &[&str] = &[
    "doc", "dot", "mpp", "pot", "pps", "ppt", "pub", "rtf", "vsd", "wbk", "xls", "xlt", "xlw",
];

const TEXT_EXTENSIONS: &[&str] = &[
    "txt", "text", "log", "csv", "tsv", "json", "xml", "md", "markdown", "yaml", "yml", "toml", "ini", "cfg", "conf",
    "html", "htm", "xhtml", "css", "rtf", "eml", "vcf", "ics", "sql", "ofx", "kml", "gpx",
];

/// O tipo de apresentação do anexo, pelo MIME declarado e pela extensão do nome.
///
/// O MIME que diz um formato vence a extensão. O que não diz — o genérico, o que só afirma
/// "é texto", o desconhecido — cede a ela: há produtor que grava `application/x-download`
/// num PDF e `text/plain` em tudo.
#[must_use]
pub fn classify(name: &SafeFileName, mime_type: Option<&str>) -> FileKind {
    let by_extension = name.extension().and_then(|extension| classify_extension(&extension));
    match mime_type.map_or(MimeHint::Unknown, classify_mime) {
        MimeHint::Format(kind) => kind,
        MimeHint::SomeText => by_extension.unwrap_or(FileKind::Text),
        MimeHint::Unknown => by_extension.unwrap_or(FileKind::Other),
    }
}

/// O quanto um MIME declarado diz do arquivo.
enum MimeHint {
    /// Um formato que o app conhece — inclusive o que ele sabe não mostrar.
    Format(FileKind),
    /// Só que é texto; a extensão pode dizer qual.
    SomeText,
    /// Nada que se aproveite.
    Unknown,
}

fn classify_mime(mime: &str) -> MimeHint {
    let lowercase = mime.to_ascii_lowercase();
    let essence = lowercase.split(';').next().unwrap_or_default().trim();
    if let Some(format) = classify_image_mime(essence) {
        return MimeHint::Format(FileKind::Image(format));
    }
    match essence {
        "application/pdf" | "application/x-pdf" | "application/acrobat" => MimeHint::Format(FileKind::Pdf),
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        | "application/vnd.oasis.opendocument.text" => MimeHint::Format(FileKind::Document),
        "application/xml" | "application/x-xml" | "application/json" | "application/csv" | "application/rtf"
        | "message/rfc822" => MimeHint::SomeText,
        // Imagem que o webview não desenha, som e vídeo; e o Office com macro, que não ganha
        // a prévia do documento sem macro ainda que a extensão diga `.docx`.
        _ if ["image/", "audio/", "video/"]
            .iter()
            .any(|prefix| essence.starts_with(prefix))
            || essence.contains("macroenabled") =>
        {
            MimeHint::Format(FileKind::Other)
        }
        _ if essence.starts_with("text/") || essence.ends_with("+xml") || essence.ends_with("+json") => {
            MimeHint::SomeText
        }
        _ => MimeHint::Unknown,
    }
}

fn classify_image_mime(essence: &str) -> Option<ImageFormat> {
    match essence {
        "image/png" | "image/x-png" => Some(ImageFormat::Png),
        "image/jpeg" | "image/jpg" | "image/pjpeg" => Some(ImageFormat::Jpeg),
        "image/gif" => Some(ImageFormat::Gif),
        "image/webp" => Some(ImageFormat::Webp),
        "image/bmp" | "image/x-bmp" | "image/x-ms-bmp" => Some(ImageFormat::Bmp),
        "image/x-icon" | "image/vnd.microsoft.icon" => Some(ImageFormat::Ico),
        "image/avif" => Some(ImageFormat::Avif),
        "image/svg+xml" => Some(ImageFormat::Svg),
        _ => None,
    }
}

fn classify_extension(extension: &str) -> Option<FileKind> {
    match extension {
        "pdf" => Some(FileKind::Pdf),
        "docx" | "odt" => Some(FileKind::Document),
        "png" => Some(FileKind::Image(ImageFormat::Png)),
        "jpg" | "jpeg" | "jfif" => Some(FileKind::Image(ImageFormat::Jpeg)),
        "gif" => Some(FileKind::Image(ImageFormat::Gif)),
        "webp" => Some(FileKind::Image(ImageFormat::Webp)),
        "bmp" => Some(FileKind::Image(ImageFormat::Bmp)),
        "ico" => Some(FileKind::Image(ImageFormat::Ico)),
        "avif" => Some(FileKind::Image(ImageFormat::Avif)),
        "svg" => Some(FileKind::Image(ImageFormat::Svg)),
        _ if TEXT_EXTENSIONS.contains(&extension) => Some(FileKind::Text),
        _ => None,
    }
}

/// O que o app faz ao abrir o anexo com o programa padrão, pela extensão do nome que vai ao
/// disco.
///
/// A lista de bloqueio parte da de anexos bloqueados do Outlook, que é a referência da
/// Microsoft para "não abrir com dois cliques". Extensão em forma de identificador de classe
/// (`nome.{…}`) também é recusada: o Explorer a trata pela classe, e não pelo tipo.
#[must_use]
pub fn open_verdict(name: &SafeFileName) -> OpenVerdict {
    let Some(extension) = name.extension() else {
        return OpenVerdict::Free;
    };
    let is_in = |list: &[&str]| list.contains(&extension.as_str());
    let is_blocked = [
        PROGRAM_EXTENSIONS,
        SCRIPT_EXTENSIONS,
        SYSTEM_EXTENSIONS,
        OFFICE_CODE_EXTENSIONS,
        DISK_IMAGE_EXTENSIONS,
    ]
    .into_iter()
    .any(is_in);
    if is_blocked || extension.starts_with('{') {
        return OpenVerdict::Blocked;
    }
    [
        (WEB_PAGE_EXTENSIONS, Risk::WebPage),
        (ARCHIVE_EXTENSIONS, Risk::Archive),
        (OFFICE_EXTENSIONS, Risk::Office),
    ]
    .into_iter()
    .find_map(|(list, risk)| is_in(list).then_some(OpenVerdict::Confirm(risk)))
    .unwrap_or(OpenVerdict::Free)
}

/// Se os bytes começam como um PDF: a assinatura `%PDF-` no primeiro KB, onde os leitores
/// a procuram (há arquivos com lixo antes do cabeçalho, e eles abrem).
#[must_use]
pub fn looks_like_pdf(bytes: &[u8]) -> bool {
    let head = bytes.get(..1024).unwrap_or(bytes);
    head.windows(5).any(|window| window == b"%PDF-")
}

#[cfg(test)]
mod tests {
    use super::{FileKind, ImageFormat, OpenVerdict, Risk, looks_like_pdf};
    use crate::file_name::safe_file_name;

    fn classify(name: &str, mime_type: Option<&str>) -> FileKind {
        super::classify(&safe_file_name(name), mime_type)
    }

    fn open_verdict(name: &str) -> OpenVerdict {
        super::open_verdict(&safe_file_name(name))
    }

    #[test]
    fn a_mime_that_names_a_format_wins_over_the_extension() {
        assert_eq!(classify("dados.bin", Some("application/pdf")), FileKind::Pdf);
        assert_eq!(classify("foto", Some("image/png")), FileKind::Image(ImageFormat::Png));
        assert_eq!(classify("nota.dat", Some("application/xml")), FileKind::Text);
        assert_eq!(classify("fatura.xml", Some("text/xml; charset=utf-8")), FileKind::Text);
        assert_eq!(
            classify("x.svg", Some("IMAGE/SVG+XML")),
            FileKind::Image(ImageFormat::Svg)
        );
        assert_eq!(
            classify(
                "contrato",
                Some("application/vnd.openxmlformats-officedocument.wordprocessingml.document")
            ),
            FileKind::Document
        );
        assert_eq!(
            classify("macro.docx", Some("application/vnd.ms-word.document.macroEnabled.12")),
            FileKind::Other,
            "o tipo com macro não ganha prévia"
        );
    }

    #[test]
    fn a_generic_missing_or_unknown_mime_defers_to_the_extension() {
        assert_eq!(classify("Contrato.PDF", None), FileKind::Pdf);
        for mime in [
            "",
            "text",
            "application/octet-stream",
            "application/x-download",
            "application/force-download",
            "application/msword",
            "application/zip",
            "text/plain",
        ] {
            assert_eq!(classify("contrato.pdf", Some(mime)), FileKind::Pdf, "{mime}");
            assert_eq!(classify("relatorio.docx", Some(mime)), FileKind::Document, "{mime}");
            assert_eq!(classify("planilha.csv", Some(mime)), FileKind::Text, "{mime}");
        }
        assert_eq!(classify("nota.csv", Some("application/vnd.ms-excel")), FileKind::Text);
        assert_eq!(classify("arquivo.zip", None), FileKind::Other);
        assert_eq!(classify("sem-extensao", None), FileKind::Other);
        assert_eq!(classify("LEIA-ME", Some("text/plain")), FileKind::Text);
        assert_eq!(classify("recado", Some("message/rfc822")), FileKind::Text);
        assert_eq!(classify("nfe.dat", Some("application/x-xml")), FileKind::Text);
    }

    #[test]
    fn only_images_the_webview_draws_are_images() {
        assert_eq!(classify("logo.svg", None), FileKind::Image(ImageFormat::Svg));
        assert_eq!(classify("foto.JFIF", None), FileKind::Image(ImageFormat::Jpeg));
        for (name, mime) in [
            ("scan.tif", None),
            ("scan.tif", Some("image/tiff")),
            ("foto.heic", Some("image/heic")),
        ] {
            assert_eq!(classify(name, mime), FileKind::Other, "{name} não tem prévia");
        }
        assert_eq!(ImageFormat::Svg.mime(), "image/svg+xml");
    }

    #[test]
    fn what_runs_code_is_blocked_in_any_case() {
        for name in [
            "setup.EXE",
            "x.js",
            "atalho.lnk",
            "script.ps1",
            "a.tar.bat",
            "sessao.rdp",
            "pagina.mht",
            "macro.xlsm",
            "planilha.xlsb",
            "suplemento.xlam",
            "disco.iso",
            "disco.vhdx",
            "consulta.iqy",
            "caderno.one",
            "instalador.appinstaller",
            "nome.{3050F4D8-98B5-11CF-BB82-00AA00BDCE0B}",
            "nota.pdf.exe. . ",
        ] {
            assert_eq!(open_verdict(name), OpenVerdict::Blocked, "{name}");
        }
    }

    /// A lista de bloqueio só cresce: os grupos podem mudar de forma, e um tipo que já foi
    /// recusado não pode passar a abrir por engano. Tirar um daqui é decisão de produto.
    #[test]
    fn no_type_ever_leaves_the_block_list() {
        for extension in [
            "ade",
            "adp",
            "app",
            "application",
            "appref-ms",
            "appx",
            "appxbundle",
            "asp",
            "aspx",
            "bas",
            "bat",
            "bgi",
            "cer",
            "chm",
            "cmd",
            "cnt",
            "com",
            "cpl",
            "crt",
            "csh",
            "der",
            "diagcab",
            "dll",
            "docm",
            "dotm",
            "exe",
            "fxp",
            "gadget",
            "grp",
            "hlp",
            "hpj",
            "hta",
            "htc",
            "img",
            "inf",
            "ins",
            "iso",
            "isp",
            "its",
            "jar",
            "jnlp",
            "js",
            "jse",
            "ksh",
            "library-ms",
            "lnk",
            "mad",
            "maf",
            "mag",
            "mam",
            "maq",
            "mar",
            "mas",
            "mat",
            "mau",
            "mav",
            "maw",
            "mcf",
            "mda",
            "mdb",
            "mde",
            "mdt",
            "mdw",
            "mdz",
            "msc",
            "msh",
            "msh1",
            "msh1xml",
            "msh2",
            "msh2xml",
            "mshxml",
            "msi",
            "msix",
            "msixbundle",
            "msp",
            "mst",
            "msu",
            "ops",
            "osd",
            "pcd",
            "pif",
            "pl",
            "plg",
            "potm",
            "ppam",
            "ppsm",
            "pptm",
            "prf",
            "prg",
            "printerexport",
            "ps1",
            "ps1xml",
            "ps2",
            "ps2xml",
            "psc1",
            "psc2",
            "psd1",
            "psdm1",
            "psm1",
            "pst",
            "py",
            "pyc",
            "pyo",
            "pyw",
            "pyz",
            "pyzw",
            "reg",
            "scf",
            "scr",
            "sct",
            "search-ms",
            "settingcontent-ms",
            "shb",
            "shs",
            "sldm",
            "sys",
            "theme",
            "tmp",
            "url",
            "vb",
            "vbe",
            "vbp",
            "vbs",
            "vhd",
            "vhdx",
            "vsmacros",
            "vsw",
            "webpnp",
            "website",
            "ws",
            "wsb",
            "wsc",
            "wsf",
            "wsh",
            "xbap",
            "xlam",
            "xll",
            "xlsm",
            "xltm",
            "xnk",
        ] {
            let name = format!("anexo.{extension}");
            assert_eq!(open_verdict(&name), OpenVerdict::Blocked, "{name}");
        }
    }

    #[test]
    fn risky_types_ask_first() {
        for (name, risk) in [
            ("pagina.HTML", Risk::WebPage),
            ("logo.svg", Risk::WebPage),
            ("fotos.zip", Risk::Archive),
            ("backup.tar.gz", Risk::Archive),
            ("carta.doc", Risk::Office),
            ("planilha.xls", Risk::Office),
            ("aula.ppt", Risk::Office),
            ("carta.rtf", Risk::Office),
        ] {
            assert_eq!(open_verdict(name), OpenVerdict::Confirm(risk), "{name}");
        }
    }

    #[test]
    fn everyday_files_open_directly() {
        for name in [
            "nota.pdf",
            "foto.png",
            "exe",
            "planilha.xlsx",
            "contrato.docx",
            "texto.txt",
            "nfe.xml",
            ".exe",
        ] {
            assert_eq!(open_verdict(name), OpenVerdict::Free, "{name}");
        }
    }

    /// O corte de um nome longo pode transformar o meio dele em extensão; o veredito é o do
    /// nome cortado, onde quer que o corte caia.
    #[test]
    fn the_verdict_is_the_one_of_the_name_that_reaches_the_disk() {
        for stem in 0..140 {
            for tail in [".exe.aaaaaaaaaaaaaaaaaaaa", ".exe aaaaaaaaaaaaaaaaaaaaa", ".exe"] {
                let name = safe_file_name(&format!("{}{tail}", "n".repeat(stem)));
                let on_disk = name.as_str().trim_end_matches(['.', ' ']);
                let runs = on_disk
                    .to_lowercase()
                    .rsplit_once('.')
                    .is_some_and(|(stem, ext)| !stem.is_empty() && ext == "exe");
                assert_eq!(super::open_verdict(&name) == OpenVerdict::Blocked, runs, "{on_disk}");
            }
        }
    }

    #[test]
    fn the_pdf_signature_is_searched_in_the_first_kilobyte() {
        assert!(looks_like_pdf(b"%PDF-1.7\n..."));
        assert!(looks_like_pdf(b"\xEF\xBB\xBFlixo antes %PDF-1.4"));
        assert!(!looks_like_pdf(b"PK\x03\x04 zip"));
        let mut late = vec![b' '; 2048];
        late.extend_from_slice(b"%PDF-1.7");
        assert!(!looks_like_pdf(&late), "assinatura depois do primeiro KB não conta");
    }
}
