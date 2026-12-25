//! O custo de abrir um PDF montado para esgotar a memória ou o tempo: qualquer que seja, ele
//! tem um teto, e o que ficou sem ler aparece como lista incompleta.
//!
//! Os arquivos são gerados aqui, têm no máximo poucos MB e cada um ataca uma conta diferente
//! do leitor. A memória é a que o alocador entregou de fato, medida enquanto o PDF abre; por
//! isso o arquivo tem um teste só — outro em paralelo entraria na conta.

use std::assert_matches;
use std::error::Error;
use std::fmt::Write as _;
use std::io::Write as _;
use std::time::{Duration, Instant};

use flate2::Compression;
use flate2::write::ZlibEncoder;
use pdf_attachments::{AttachmentIndex, ExtractLimits, OpenError, signatures};
use peak_alloc::PeakAlloc;

#[global_allocator]
static MEMORY: PeakAlloc = PeakAlloc;

type Bytes = Result<Vec<u8>, Box<dyn Error>>;
type Build = fn() -> Bytes;

/// O máximo que a leitura pode ocupar além do próprio arquivo. O documento inteiro na
/// memória pediria de 600 MB a dezenas de GB para estes mesmos arquivos.
const MAX_MEMORY: usize = 200 * 1024 * 1024;

/// Folga larga, para o build sem otimização numa máquina ocupada: o que se quer pegar é o
/// custo que cresce com o produto de duas contas, que aqui levaria horas.
const MAX_TIME: Duration = Duration::from_mins(1);

/// As três partes que todo PDF tem, e o catálogo com o que o caso acrescenta a ele.
fn basics(catalog: &str) -> Vec<(u32, Vec<u8>)> {
    vec![
        (1, format!("<</Type/Catalog/Pages 2 0 R{catalog}>>").into_bytes()),
        (2, b"<</Type/Pages/Kids[3 0 R]/Count 1>>".to_vec()),
        (3, b"<</Type/Page/Parent 2 0 R>>".to_vec()),
    ]
}

fn stream(dict: &str, content: &[u8]) -> Bytes {
    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::best());
    encoder.write_all(content)?;
    let packed = encoder.finish()?;
    let head = format!("<<{dict}/Filter/FlateDecode/Length {}>>stream\n", packed.len());
    Ok([head.as_bytes(), &packed, b"\nendstream"].concat())
}

/// O corpo do arquivo e a posição de cada objeto.
fn body(objects: &[(u32, Vec<u8>)]) -> (Vec<u8>, Vec<(u32, usize)>) {
    let mut bytes = b"%PDF-1.7\n".to_vec();
    let mut places = Vec::new();
    for (number, content) in objects {
        places.push((*number, bytes.len()));
        bytes.extend_from_slice(format!("{number} 0 obj\n").as_bytes());
        bytes.extend_from_slice(content);
        bytes.extend_from_slice(b"\nendobj\n");
    }
    (bytes, places)
}

/// Fecha o arquivo com a tabela em texto.
fn with_table((mut bytes, places): (Vec<u8>, Vec<(u32, usize)>)) -> Bytes {
    let start = bytes.len();
    let mut table = String::from("xref\n");
    for (number, offset) in places {
        write!(table, "{number} 1\n{offset:010} 00000 n \n")?;
    }
    write!(table, "trailer\n<</Root 1 0 R>>\nstartxref\n{start}\n%%EOF\n")?;
    bytes.extend_from_slice(table.as_bytes());
    Ok(bytes)
}

/// Fecha o arquivo com a tabela num stream de linhas `1 4 2`: os objetos de `places` e, em
/// `inside`, os que estão num stream de objetos.
fn with_compressed_table(
    (mut bytes, places): (Vec<u8>, Vec<(u32, usize)>),
    inside: impl Iterator<Item = (u32, u32)>,
) -> Bytes {
    let start = bytes.len();
    let mut rows = Vec::new();
    let mut index = String::new();
    let direct = places
        .into_iter()
        .map(|(number, offset)| Ok((number, 1, u32::try_from(offset)?)));
    for row in direct.chain(inside.map(|(number, container)| Ok((number, 2, container)))) {
        let (number, kind, value): (u32, u8, u32) = row.map_err(|error: std::num::TryFromIntError| error)?;
        write!(index, "{number} 1 ")?;
        rows.push(kind);
        rows.extend_from_slice(&value.to_be_bytes());
        rows.extend_from_slice(&[0, 0]);
    }
    let table = stream(
        &format!("/Type/XRef/W[1 4 2]/Index[{index}]/Root 1 0 R/Size 9999999"),
        &rows,
    )?;
    bytes.extend_from_slice(b"9000000 0 obj\n");
    bytes.extend_from_slice(&table);
    bytes.extend_from_slice(format!("\nendobj\nstartxref\n{start}\n%%EOF\n").as_bytes());
    Ok(bytes)
}

/// Um stream de objetos que é um vetor de zeros: dois bytes comprimidos por item, e mais de
/// cem na memória depois de lido.
fn long_array_in_an_object_stream() -> Bytes {
    let content = ["50 0 [", &"0 ".repeat(12_000_000), "]"].concat();
    let mut objects = basics("/AF 50 0 R");
    objects.push((40, stream("/Type/ObjStm/N 1/First 5", content.as_bytes())?));
    with_compressed_table(body(&objects), [(50, 40)].into_iter())
}

/// Muitos objetos citados, cada um num stream de objetos que descomprime em alguns MB.
fn many_large_object_streams() -> Bytes {
    let filler = "0 ".repeat(2_000_000);
    let mut names = String::new();
    let mut objects = basics("/Names<</EmbeddedFiles 4 0 R>>");
    for number in 0..150_u32 {
        write!(names, "(a){} 0 R", 5000 + number)?;
        let content = format!("{} 0 [{filler}]", 5000 + number);
        objects.push((1000 + number, stream("/Type/ObjStm/N 1/First 7", content.as_bytes())?));
    }
    objects.push((4, format!("<</Names[{names}]>>").into_bytes()));
    with_compressed_table(body(&objects), (0..150).map(|number| (5000 + number, 1000 + number)))
}

/// Milhares de objetos que começam em lugares diferentes do mesmo vetor, todos citados.
fn objects_that_share_one_array() -> Bytes {
    let mut cited = String::new();
    for number in 100..5_100 {
        write!(cited, "{number} 0 R ")?;
    }
    let (mut bytes, mut places) = body(&basics(&format!("/AF[{cited}]")));
    for number in 100..5_100 {
        places.push((number, bytes.len() + 1));
        bytes.extend_from_slice(format!("%{number} 0 obj\n").as_bytes());
    }
    bytes.extend_from_slice(["[", &"0 ".repeat(100_000), "]\nendobj\n"].concat().as_bytes());
    with_table((bytes, places))
}

/// Milhares de anexos cujo conteúdo é o resto do arquivo inteiro.
fn attachments_that_share_their_content() -> Bytes {
    const COUNT: u32 = 3_000;
    let mut names = String::new();
    for number in 0..COUNT {
        write!(names, "(a{number})<</EF<</F {} 0 R>>>>", 100 + number)?;
    }
    let (mut bytes, mut places) = body(&basics(&format!("/Names<</EmbeddedFiles<</Names[{names}]>>>>")));
    let padding = vec![b' '; 1_000_000];
    let head = |number: u32, length: usize| format!("{number:06} 0 obj\n<</Length {length:09}>>stream\n");
    let head_bytes = head(0, 0).len();
    for number in 0..COUNT {
        places.push((100 + number, bytes.len()));
        let after = usize::try_from(COUNT - number - 1)?;
        bytes.extend_from_slice(head(100 + number, after * head_bytes + padding.len()).as_bytes());
    }
    bytes.extend_from_slice(&padding);
    bytes.extend_from_slice(b"\nendstream\nendobj\n");
    with_table((bytes, places))
}

/// Uma tabela comprimida com dezenas de milhões de linhas.
fn table_with_too_many_rows() -> Bytes {
    let (mut bytes, _) = body(&basics(""));
    let start = bytes.len();
    let rows = vec![1; 40_000_000];
    let table = stream("/Type/XRef/W[1 0 0]/Index[0 40000000]/Root 1 0 R/Size 40000000", &rows)?;
    bytes.extend_from_slice(b"9 0 obj\n");
    bytes.extend_from_slice(&table);
    bytes.extend_from_slice(format!("\nendobj\nstartxref\n{start}\n%%EOF\n").as_bytes());
    Ok(bytes)
}

/// Uma tabela cujo preditor declara uma linha de 2 GB sobre cem bytes de dados.
fn table_with_a_huge_predictor_row() -> Bytes {
    let (mut bytes, _) = body(&basics(""));
    let start = bytes.len();
    let table = stream(
        "/Type/XRef/W[1 4 1]/Root 1 0 R/Size 4/DecodeParms<</Predictor 12/Columns 2147483647>>",
        &[0; 100],
    )?;
    bytes.extend_from_slice(b"9 0 obj\n");
    bytes.extend_from_slice(&table);
    bytes.extend_from_slice(format!("\nendobj\nstartxref\n{start}\n%%EOF\n").as_bytes());
    Ok(bytes)
}

/// Uma árvore de campos em que cada nível traz um vetor enorme, alcançada pelas assinaturas.
fn fields_with_a_long_array_per_level() -> Bytes {
    let filler = "0 ".repeat(100_000);
    let mut objects = basics("/AcroForm<</Fields[10 0 R]>>");
    for level in 0..20_u32 {
        let field = format!("<</FT/Sig/ByteRange[0 1 2 3]/Kids[{} 0 R {filler}]>>", 11 + level);
        objects.push((10 + level, field.into_bytes()));
    }
    with_table(body(&objects))
}

/// Streams de objetos em fila: o tamanho de cada um está dentro do seguinte, e lê-los um por
/// causa do outro gastaria a pilha.
fn object_streams_that_need_one_another() -> Bytes {
    const COUNT: u32 = 2_000;
    let mut objects = basics("/AF 5000 0 R");
    for number in 0..COUNT {
        // Nove bytes, que é também o valor do objeto guardado.
        let content = format!("{} 0 9 ", 5_000 + number);
        let head = format!("<</Type/ObjStm/N 1/First 7/Length {} 0 R>>stream\n", 5_001 + number);
        objects.push((1_000 + number, [&head, &content, "\nendstream"].concat().into_bytes()));
    }
    let inside = (0..COUNT).map(|number| (5_000 + number, 1_000 + number));
    with_compressed_table(body(&objects), inside)
}

/// Uma página com muitas anotações, citada tantas vezes quantas elas são.
fn one_page_cited_many_times() -> Bytes {
    const COUNT: u32 = 20_000;
    let mut annotations = String::new();
    for number in 0..COUNT {
        write!(annotations, "{} 0 R ", 100 + number)?;
    }
    let kids = "3 0 R ".repeat(usize::try_from(COUNT)?);
    let mut objects = vec![
        (1, b"<</Type/Catalog/Pages 2 0 R>>".to_vec()),
        (2, format!("<</Type/Pages/Kids[{kids}]/Count {COUNT}>>").into_bytes()),
        (3, format!("<</Type/Page/Annots[{annotations}]>>").into_bytes()),
    ];
    objects.extend((0..COUNT).map(|number| (100 + number, b"<</AF[]>>".to_vec())));
    with_table(body(&objects))
}

#[test]
fn the_cost_of_opening_a_pdf_has_a_ceiling() -> Result<(), Box<dyn Error>> {
    // O que se espera de cada um: quantos anexos, e se a lista se diz incompleta. A que não
    // deixou nada de fora não pode dizer que deixou.
    let cases: [(&str, Build, (usize, bool)); 10] = [
        ("vetor longo num stream", long_array_in_an_object_stream, (0, true)),
        ("streams de objetos grandes", many_large_object_streams, (0, true)),
        ("objetos sobre o mesmo vetor", objects_that_share_one_array, (0, true)),
        (
            "anexos sobrepostos",
            attachments_that_share_their_content,
            (3_000, false),
        ),
        ("tabela com linhas demais", table_with_too_many_rows, (0, true)),
        ("preditor com linha enorme", table_with_a_huge_predictor_row, (0, false)),
        ("campos com vetor longo", fields_with_a_long_array_per_level, (0, false)),
        ("streams em fila", object_streams_that_need_one_another, (0, true)),
        ("página repetida", one_page_cited_many_times, (0, false)),
        ("arquivo comum", || with_table(body(&basics(""))), (0, false)),
    ];
    for (name, build, expected) in cases {
        let bytes = build().map_err(|error| format!("{name}: {error}"))?;
        assert!(bytes.len() < 5 * 1024 * 1024, "{name}: o arquivo tem de ser pequeno");
        let before = MEMORY.current_usage();
        MEMORY.reset_peak_usage();
        let start = Instant::now();

        let index = AttachmentIndex::open(&bytes, None).map_err(|error| format!("{name}: {error}"))?;
        if let Some(first) = index.attachments().next() {
            index.extract(&bytes, first.id, ExtractLimits::default())?;
        }
        let signed = signatures::read(&bytes, None);

        let peak = MEMORY.peak_usage().saturating_sub(before);
        assert!(peak < MAX_MEMORY, "{name}: a leitura ocupou {peak} bytes");
        assert!(start.elapsed() < MAX_TIME, "{name}: {:?}", start.elapsed());
        assert_eq!((index.attachments().len(), index.is_incomplete()), expected, "{name}");
        // Assinatura que não se leu por inteiro é erro, e não uma lista vazia.
        match signed {
            Ok(signed) => {
                assert!(!signed.is_incomplete && !name.starts_with("campos"), "{name}");
                assert_eq!(signed.found, [], "{name}");
            }
            Err(error) => assert_matches!(error, OpenError::TooCostly, "{name}"),
        }
    }
    Ok(())
}
