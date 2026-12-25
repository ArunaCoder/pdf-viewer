//! O índice contra arquivos estragados ao acaso: seja qual for o byte trocado, a leitura
//! termina com uma lista ou com um erro, e nunca com um pânico ou além do limite pedido.
//!
//! A semente é fixa: a falha que aparecer aqui se repete.

use std::error::Error;
use std::fs;
use std::path::Path;
use std::time::{Duration, Instant};

use pdf_attachments::{AttachmentIndex, ExtractLimits};

/// Quantas vezes cada arquivo do acervo é estragado. O bastante para uma regressão grossa,
/// e pouco o bastante para o teste caber no portão.
const ROUNDS: usize = 60;

/// Folga larga: o que se quer pegar é a leitura que não termina, não a máquina ocupada.
const MAX_TIME: Duration = Duration::from_secs(30);

const LIMITS: ExtractLimits = ExtractLimits { max_bytes: 1 << 20 };

/// Um gerador `xorshift`: basta que a sequência seja variada e sempre a mesma.
struct Random(u64);

impl Random {
    const fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }

    fn below(&mut self, limit: usize) -> usize {
        let limit = u64::try_from(limit.max(1)).unwrap_or(u64::MAX);
        usize::try_from(self.next() % limit).unwrap_or(0)
    }

    const fn byte(&mut self) -> u8 {
        let [byte, ..] = self.next().to_le_bytes();
        byte
    }
}

/// Troca bytes, apaga um trecho, repete um trecho ou troca um número por outro enorme.
fn damage(bytes: &mut Vec<u8>, random: &mut Random) {
    let at = random.below(bytes.len());
    let end = (at + 1 + random.below(40)).min(bytes.len());
    match random.below(4) {
        0 => {
            let byte = random.byte();
            bytes.splice(at..end.min(at + 1), [byte]);
        }
        1 => {
            bytes.drain(at..end);
        }
        2 => {
            let copy: Vec<u8> = bytes.get(at..end).unwrap_or_default().to_vec();
            bytes.splice(at..at, copy);
        }
        _ => {
            let digits = bytes
                .iter()
                .skip(at)
                .position(u8::is_ascii_digit)
                .map_or(at, |offset| at + offset);
            bytes.splice(digits..(digits + 1).min(bytes.len()), *b"99999999");
        }
    }
}

fn read_everything(bytes: &[u8]) {
    for password in [None, Some("abre")] {
        let Ok(index) = AttachmentIndex::open(bytes, password) else {
            continue;
        };
        for attachment in index.attachments() {
            assert!(!attachment.file_name().as_str().is_empty());
            if let Ok(extracted) = index.extract(bytes, attachment.id, LIMITS) {
                assert!(u64::try_from(extracted.bytes.len()).is_ok_and(|size| size <= LIMITS.max_bytes));
            }
        }
    }
}

#[test]
fn damaged_files_end_in_a_list_or_an_error() -> Result<(), Box<dyn Error>> {
    let mut random = Random(0x5EED_CAFE_F00D_1234);
    let mut files: Vec<_> = fs::read_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/corpus"))?
        .map(|entry| entry.map(|entry| entry.path()))
        .collect::<Result<_, _>>()?;
    files.sort();
    assert!(!files.is_empty(), "o acervo não pode sumir em silêncio");
    for file in files {
        let original = fs::read(&file)?;
        for round in 0..ROUNDS {
            let mut bytes = original.clone();
            for _ in 0..=random.below(4) {
                damage(&mut bytes, &mut random);
            }
            let start = Instant::now();
            read_everything(&bytes);
            assert!(start.elapsed() < MAX_TIME, "{} na rodada {round}", file.display());
        }
    }
    Ok(())
}
