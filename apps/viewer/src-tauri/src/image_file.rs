//! A imagem que a pessoa põe na página: lida do arquivo que ela escolheu no seletor nativo.
//!
//! O webview a decodifica inteira na memória, e o arquivo pode ter vindo de qualquer lugar.
//! Por isso ela só sai daqui depois de conferidos o formato — pelos bytes, não pelo nome —, o
//! tamanho do arquivo e as dimensões que ele declara: um arquivo de poucos KB pode pedir
//! gigabytes ao ser aberto.

use std::fs::File;
use std::io::Read as _;
use std::path::Path;

use crate::error::{IpcError, IpcErrorCode};

/// O maior arquivo de imagem aceito.
pub const MAX_IMAGE_BYTES: u64 = 25 * 1024 * 1024;

/// As maiores dimensões aceitas, em pixels: cabem a foto de um celular e a página inteira
/// digitalizada, que decodificadas ocupam quatro bytes por pixel.
const MAX_IMAGE_PIXELS: u64 = 64_000_000;

/// As extensões que o seletor oferece.
pub const EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "jfif", "webp", "gif", "bmp"];

/// Lê a imagem de `path`, conferida.
pub fn read_image(path: &Path) -> Result<Vec<u8>, IpcError> {
    let failed = |error: std::io::Error| IpcError::reading(path, &error);
    let mut bytes = Vec::new();
    File::open(path)
        .map_err(failed)?
        .take(MAX_IMAGE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(failed)?;
    check(&bytes)?;
    Ok(bytes)
}

fn check(bytes: &[u8]) -> Result<(), IpcError> {
    if u64::try_from(bytes.len()).is_ok_and(|size| size > MAX_IMAGE_BYTES) {
        return Err(IpcError::new(
            IpcErrorCode::ImageTooLarge,
            format!("the image file is larger than {MAX_IMAGE_BYTES} bytes"),
        ));
    }
    let (width, height) = dimensions(bytes).ok_or_else(|| {
        IpcError::new(
            IpcErrorCode::UnsupportedImage,
            "the file is not an image the viewer can insert",
        )
    })?;
    if u64::from(width) * u64::from(height) > MAX_IMAGE_PIXELS {
        return Err(IpcError::new(
            IpcErrorCode::ImageTooLarge,
            format!("the image is {width}x{height} pixels"),
        ));
    }
    Ok(())
}

/// A largura e a altura que o cabeçalho da imagem declara; `None` se os bytes não são de um
/// dos formatos aceitos ou se ela não tem tamanho nenhum.
fn dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    let found = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some((big_endian(bytes, 16, 4)?, big_endian(bytes, 20, 4)?))
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        jpeg_dimensions(bytes)
    } else if bytes.starts_with(b"GIF8") {
        Some((little_endian(bytes, 6, 2)?, little_endian(bytes, 8, 2)?))
    } else if bytes.starts_with(b"BM") {
        bmp_dimensions(bytes)
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        webp_dimensions(bytes)
    } else {
        None
    };
    found.filter(|(width, height)| *width > 0 && *height > 0)
}

/// Anda pelos segmentos do JPEG até o do quadro, que traz as dimensões.
fn jpeg_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    let mut at = 2;
    loop {
        if *bytes.get(at)? != 0xff {
            return None;
        }
        let marker = *bytes.get(at + 1)?;
        match marker {
            // Enchimento entre segmentos.
            0xff => at += 1,
            // Os quadros: do SOF0 ao SOF15, fora as tabelas que dividem a faixa com eles.
            0xc0..=0xc3 | 0xc5..=0xc7 | 0xc9..=0xcb | 0xcd..=0xcf => {
                return Some((big_endian(bytes, at + 7, 2)?, big_endian(bytes, at + 5, 2)?));
            }
            _ => {
                let length = usize::try_from(big_endian(bytes, at + 2, 2)?).ok()?;
                at = at.checked_add(2)?.checked_add(length)?;
            }
        }
    }
}

/// O BMP antigo, do OS/2, guarda as dimensões em dois bytes; no do Windows a altura é negativa
/// quando a imagem vem de cima para baixo.
fn bmp_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    if little_endian(bytes, 14, 4)? == 12 {
        return Some((little_endian(bytes, 18, 2)?, little_endian(bytes, 20, 2)?));
    }
    let signed = |at: usize| Some(i32::from_le_bytes(bytes.get(at..at + 4)?.try_into().ok()?).unsigned_abs());
    Some((signed(18)?, signed(22)?))
}

fn webp_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    match bytes.get(12..16)? {
        b"VP8X" => Some((little_endian(bytes, 24, 3)? + 1, little_endian(bytes, 27, 3)? + 1)),
        b"VP8L" => {
            let packed = little_endian(bytes, 21, 4)?;
            Some(((packed & 0x3fff) + 1, ((packed >> 14) & 0x3fff) + 1))
        }
        b"VP8 " => Some((
            little_endian(bytes, 26, 2)? & 0x3fff,
            little_endian(bytes, 28, 2)? & 0x3fff,
        )),
        _ => None,
    }
}

fn big_endian(bytes: &[u8], at: usize, size: usize) -> Option<u32> {
    let field = bytes.get(at..at.checked_add(size)?)?;
    Some(field.iter().fold(0, |value, byte| (value << 8) | u32::from(*byte)))
}

fn little_endian(bytes: &[u8], at: usize, size: usize) -> Option<u32> {
    let field = bytes.get(at..at.checked_add(size)?)?;
    Some(
        field
            .iter()
            .rev()
            .fold(0, |value, byte| (value << 8) | u32::from(*byte)),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    type TestResult = Result<(), Box<dyn std::error::Error>>;

    fn png(width: u32, height: u32) -> Vec<u8> {
        let mut bytes = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR".to_vec();
        bytes.extend(width.to_be_bytes());
        bytes.extend(height.to_be_bytes());
        bytes
    }

    fn code(bytes: &[u8]) -> Option<IpcErrorCode> {
        check(bytes).err().map(|error| error.code)
    }

    #[test]
    fn reads_the_dimensions_of_each_accepted_format() {
        assert_eq!(dimensions(&png(640, 480)), Some((640, 480)), "PNG");

        // O segmento do aplicativo vem antes do quadro, com um byte de enchimento entre os dois.
        let jpeg = [
            0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xff, 0xc2, 0, 11, 8, 1, 0xe0, 2, 0x80, 1,
        ];
        assert_eq!(dimensions(&jpeg), Some((640, 480)), "JPEG progressivo");

        assert_eq!(dimensions(b"GIF89a\x80\x02\xe0\x01"), Some((640, 480)), "GIF");

        let mut bmp = b"BM".to_vec();
        bmp.resize(14, 0);
        bmp.extend(40_u32.to_le_bytes());
        bmp.extend(640_i32.to_le_bytes());
        bmp.extend((-480_i32).to_le_bytes());
        assert_eq!(dimensions(&bmp), Some((640, 480)), "BMP de cima para baixo");

        let webp = |chunk: &[u8], rest: &[u8]| [b"RIFF\0\0\0\0WEBP", chunk, b"\0\0\0\0", rest].concat();
        let extended = webp(b"VP8X", &[0, 0, 0, 0, 0x7f, 2, 0, 0xdf, 1, 0]);
        assert_eq!(dimensions(&extended), Some((640, 480)), "WebP estendido");
        let lossless = webp(b"VP8L", &[0x2f, 0x7f, 0xc2, 0x77, 0]);
        assert_eq!(dimensions(&lossless), Some((640, 480)), "WebP sem perda");
        let lossy = webp(b"VP8 ", &[0, 0, 0, 0x9d, 1, 0x2a, 0x80, 2, 0xe0, 1]);
        assert_eq!(dimensions(&lossy), Some((640, 480)), "WebP com perda");
    }

    #[test]
    fn refuses_what_is_not_an_image() {
        for (bytes, what) in [
            (&b"%PDF-1.7"[..], "PDF"),
            (b"<svg xmlns='http://www.w3.org/2000/svg'/>", "SVG, que leva script"),
            (b"", "arquivo vazio"),
            (b"\x89PNG\r\n\x1a\n", "PNG cortado"),
            (&[0xff, 0xd8, 0xff], "JPEG cortado"),
        ] {
            assert_eq!(code(bytes), Some(IpcErrorCode::UnsupportedImage), "{what}");
        }
        assert_eq!(
            code(&png(0, 480)),
            Some(IpcErrorCode::UnsupportedImage),
            "imagem sem largura"
        );
    }

    #[test]
    fn refuses_an_image_that_would_not_fit_in_memory() {
        assert_eq!(code(&png(8064, 6048)), None, "a foto do celular passa");
        assert_eq!(code(&png(65_535, 65_535)), Some(IpcErrorCode::ImageTooLarge));
        assert_eq!(code(&png(u32::MAX, u32::MAX)), Some(IpcErrorCode::ImageTooLarge));
    }

    #[test]
    fn stops_reading_a_file_that_is_too_large() -> TestResult {
        let folder = tempfile::tempdir()?;
        let path = folder.path().join("grande.png");
        std::fs::write(&path, png(10, 10))?;
        assert_eq!(read_image(&path)?, png(10, 10), "a imagem chega como está no arquivo");
        File::options().write(true).open(&path)?.set_len(MAX_IMAGE_BYTES + 1)?;
        let refused = read_image(&path).err().map(|error| error.code);
        assert_eq!(refused, Some(IpcErrorCode::ImageTooLarge));
        Ok(())
    }
}
