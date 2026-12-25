//! As assinaturas declaradas contra PDFs montados byte a byte: a cobertura é feita de
//! posições no arquivo, e só um arquivo escrito à mão as tem onde o teste diz que estão.

use std::assert_matches;
use std::collections::BTreeMap;
use std::error::Error;

use lopdf::{Document, EncryptionState, EncryptionVersion, Object, Permissions};
use pdf_attachments::OpenError;
use pdf_attachments::signatures::{self, Coverage, Profile, Seal, Signature, SignatureKind};

type TestResult = Result<(), Box<dyn Error>>;

/// As assinaturas de um arquivo que se lê por inteiro.
fn read(bytes: &[u8], password: Option<&str>) -> Result<Vec<Signature>, OpenError> {
    let signatures = signatures::read(bytes, password)?;
    assert!(!signatures.is_incomplete, "nada ficou por ler");
    Ok(signatures.found)
}

/// O valor da assinatura nos arquivos de teste: o que importa é o lugar que ele ocupa.
const VALUE: &str = "<30820100>";

/// As posições do `/ByteRange` antes de se saber onde o valor caiu, na largura final.
const PLACEHOLDER: &str = "[0000000000 0000000000 0000000000 0000000000]";

/// Um PDF escrito em revisões, cada uma acrescentada ao fim da anterior.
struct Revisions {
    bytes: Vec<u8>,
    previous_xref: Option<usize>,
    size: u32,
}

impl Revisions {
    const fn new() -> Self {
        Self {
            bytes: Vec::new(),
            previous_xref: None,
            size: 1,
        }
    }

    /// Acrescenta `objects` e a tabela deles. O catálogo é o objeto 1.
    fn append(&mut self, objects: &[(u32, String)]) {
        if self.bytes.is_empty() {
            self.bytes.extend_from_slice(b"%PDF-1.7\n");
        }
        let mut offsets = BTreeMap::new();
        for (id, body) in objects {
            offsets.insert(*id, self.bytes.len());
            self.bytes
                .extend_from_slice(format!("{id} 0 obj\n{body}\nendobj\n").as_bytes());
        }
        let xref = self.bytes.len();
        let last = offsets.keys().next_back().copied().unwrap_or_default();
        self.size = self.size.max(last + 1);
        let entries: Vec<String> = offsets
            .iter()
            .map(|(id, offset)| format!("{id} 1\n{offset:010} 00000 n \n"))
            .collect();
        let previous = self.previous_xref.map(|at| format!(" /Prev {at}")).unwrap_or_default();
        let table = format!(
            "xref\n0 1\n0000000000 65535 f \n{}trailer\n<< /Size {} /Root 1 0 R{previous} >>\nstartxref\n{xref}\n%%EOF\n",
            entries.concat(),
            self.size
        );
        self.bytes.extend_from_slice(table.as_bytes());
        self.previous_xref = Some(xref);
    }

    /// Escreve no último `/ByteRange` as posições do arquivo como ele está: tudo, menos o
    /// valor da assinatura.
    fn sign(&mut self) -> TestResult {
        let text = String::from_utf8(self.bytes.clone())?;
        let range = text.rfind(PLACEHOLDER).ok_or("o /ByteRange por preencher")?;
        let value = text.rfind(VALUE).ok_or("o valor da assinatura")?;
        let after = value + VALUE.len();
        let filled = format!("[{:010} {value:010} {after:010} {:010}]", 0, text.len() - after);
        self.bytes.splice(range..range + PLACEHOLDER.len(), filled.into_bytes());
        Ok(())
    }
}

fn signature(entries: &str) -> String {
    format!("<< /Type /Sig /Filter /Adobe.PPKLite {entries} /ByteRange {PLACEHOLDER} /Contents {VALUE} >>")
}

fn base(fields: &str) -> Vec<(u32, String)> {
    vec![
        (
            1,
            format!("<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [{fields}] /SigFlags 3 >> >>"),
        ),
        (2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_owned()),
        (3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>".to_owned()),
    ]
}

fn field(name: &str, value: u32) -> String {
    format!("<< /FT /Sig /T ({name}) /V {value} 0 R >>")
}

/// Um documento assinado uma vez, sem nada depois.
fn signed_once() -> Result<Revisions, Box<dyn Error>> {
    let mut pdf = Revisions::new();
    let mut objects = base("4 0 R");
    objects.push((4, field("Assinatura1", 5)));
    objects.push((
        5,
        signature("/Name (Ana Lima) /Reason (Aprovo) /Location (Recife) /M (D:20260302101500-03'00')"),
    ));
    pdf.append(&objects);
    pdf.sign()?;
    Ok(pdf)
}

fn coverages(signatures: &[Signature]) -> Vec<Coverage> {
    signatures.iter().map(|signature| signature.coverage).collect()
}

#[test]
fn an_unsigned_document_has_no_signatures() -> TestResult {
    let mut pdf = Revisions::new();
    pdf.append(&base(""));
    assert_eq!(read(&pdf.bytes, None)?, []);
    Ok(())
}

#[test]
fn a_signature_says_who_when_and_why_and_covers_the_whole_file() -> TestResult {
    let signatures = read(&signed_once()?.bytes, None)?;
    let [signature] = signatures.as_slice() else {
        return Err("deveria haver uma assinatura".into());
    };
    assert_eq!(signature.kind, SignatureKind::Signature);
    assert_eq!(signature.signer.as_deref(), Some("Ana Lima"));
    assert_eq!(signature.reason.as_deref(), Some("Aprovo"));
    assert_eq!(signature.location.as_deref(), Some("Recife"));
    assert_eq!(
        signature.signed_at.map(|date| date.to_iso8601()).as_deref(),
        Some("2026-03-02T10:15:00-03:00")
    );
    assert_eq!(signature.coverage, Coverage::WholeDocument);
    Ok(())
}

/// Quase todo gerador grava o campo e a anotação que o desenha na página num objeto só.
/// O nome da faixa pode ter letras trocadas pelo código delas, e continua sendo o mesmo nome.
#[test]
fn a_range_named_with_codes_is_still_a_signature() -> TestResult {
    let whole = String::from_utf8(signed_once()?.bytes)?;
    for (name, count) in [
        ("/Byte#52ange", 1),
        ("/#42yteRange", 1),
        ("/ByteRang#65", 1),
        ("/#42#79#74#65#52#61#6e#67#65", 1),
        ("/ByteRange#73", 0),
        ("/Byte#53ange", 0),
        ("/Byte#5", 0),
    ] {
        // As posições do arquivo mudam com o tamanho do nome, e aqui só importa que ele se ache.
        let bytes = whole.replace("/ByteRange", name).into_bytes();
        let signatures = signatures::read(&bytes, None)?;
        assert_eq!(signatures.found.len(), count, "{name}");
    }
    Ok(())
}

#[test]
fn a_field_that_is_its_own_annotation_is_read() -> TestResult {
    let mut pdf = Revisions::new();
    let mut objects = base("4 0 R");
    objects.push((
        4,
        "<< /Type /Annot /Subtype /Widget /Rect [9 9 99 40] /FT /Sig /T (Assinatura1) /V 5 0 R >>".to_owned(),
    ));
    objects.push((5, signature("/Name (Ana Lima)")));
    pdf.append(&objects);
    pdf.sign()?;
    let signatures = read(&pdf.bytes, None)?;
    let signers: Vec<_> = signatures.iter().map(|s| s.signer.as_deref()).collect();
    assert_eq!(signers, [Some("Ana Lima")]);
    Ok(())
}

#[test]
fn blank_space_after_the_file_is_not_a_change() -> TestResult {
    let mut pdf = signed_once()?;
    pdf.bytes.extend_from_slice(b"\r\n\0 ");
    assert_eq!(coverages(&read(&pdf.bytes, None)?), [Coverage::WholeDocument]);
    Ok(())
}

#[test]
fn content_written_after_the_signature_is_reported() -> TestResult {
    let mut pdf = signed_once()?;
    pdf.append(&[(3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] >>".to_owned())]);
    assert_eq!(coverages(&read(&pdf.bytes, None)?), [Coverage::ChangedAfter]);
    Ok(())
}

#[test]
fn the_first_of_two_signatures_comes_first_and_knows_there_is_another() -> TestResult {
    let mut pdf = signed_once()?;
    let mut objects = base("6 0 R 4 0 R");
    objects.push((6, field("Assinatura2", 7)));
    objects.push((7, signature("/Name (Bruno Reis)")));
    pdf.append(&objects);
    pdf.sign()?;
    let signatures = read(&pdf.bytes, None)?;
    let signers: Vec<_> = signatures.iter().filter_map(|s| s.signer.as_deref()).collect();
    assert_eq!(
        signers,
        ["Ana Lima", "Bruno Reis"],
        "a ordem é a de quem assinou primeiro"
    );
    assert_eq!(
        coverages(&signatures),
        [Coverage::BeforeLaterSignature, Coverage::WholeDocument]
    );
    Ok(())
}

#[test]
fn a_range_that_leaves_content_out_is_incomplete() -> TestResult {
    let whole = signed_once()?.bytes;
    let text = String::from_utf8(whole.clone())?;
    let start = text.find("/ByteRange [").ok_or("o /ByteRange")? + "/ByteRange [".len();
    let with_range = |range: &str| {
        let mut bytes = whole.clone();
        bytes.splice(start..start + PLACEHOLDER.len() - 2, range.bytes());
        bytes
    };
    let value = text.rfind(VALUE).ok_or("o valor")?;
    let after = value + VALUE.len();
    let rest = whole.len() - after;
    let cases = [
        ("um buraco maior que o valor", [0, value - 20, after, rest]),
        ("o começo do arquivo de fora", [9, value, after, rest]),
        ("um fim além do arquivo", [0, value, after, rest + 1]),
        ("os trechos fora de ordem", [0, after, value, rest]),
        ("um tamanho que não cabe na conta", [0, value, after, 9_999_999_999]),
    ];
    for (case, [a, b, c, d]) in cases {
        let bytes = with_range(&format!("{a:010} {b:010} {c:010} {d:010}"));
        assert_eq!(coverages(&read(&bytes, None)?), [Coverage::Incomplete], "{case}");
    }
    Ok(())
}

#[test]
fn a_document_timestamp_is_not_a_signer() -> TestResult {
    let mut pdf = Revisions::new();
    let mut objects = base("4 0 R");
    objects.push((4, field("Carimbo", 5)));
    objects.push((5, signature("/SubFilter /ETSI.RFC3161")));
    pdf.append(&objects);
    pdf.sign()?;
    let kinds: Vec<_> = read(&pdf.bytes, None)?.iter().map(|s| s.kind).collect();
    assert_eq!(kinds, [SignatureKind::Timestamp]);
    Ok(())
}

#[test]
fn the_field_type_is_inherited_and_a_shared_or_empty_value_is_not_repeated() -> TestResult {
    let mut pdf = Revisions::new();
    let mut objects = base("4 0 R 6 0 R 8 0 R 9 0 R");
    // O tipo vem do pai; o valor é citado por dois campos.
    objects.push((4, "<< /FT /Sig /T (grupo) /Kids [7 0 R] >>".to_owned()));
    objects.push((7, "<< /T (filho) /Parent 4 0 R /V 5 0 R >>".to_owned()));
    objects.push((6, field("outro", 5)));
    // Campo por assinar, e um campo de texto cujo valor imita uma assinatura.
    objects.push((8, "<< /FT /Sig /T (vazio) >>".to_owned()));
    objects.push((9, "<< /FT /Tx /T (texto) /V << /ByteRange [0 1 2 3] >> >>".to_owned()));
    objects.push((5, signature("/Name (Ana Lima)")));
    pdf.append(&objects);
    pdf.sign()?;
    assert_eq!(read(&pdf.bytes, None)?.len(), 1);
    Ok(())
}

#[test]
fn a_cyclic_field_tree_is_walked_once_and_terminates() -> TestResult {
    let mut pdf = Revisions::new();
    let mut objects = base("4 0 R");
    objects.push((4, "<< /FT /Sig /T (a) /Kids [6 0 R 4 0 R] >>".to_owned()));
    objects.push((6, "<< /T (b) /Kids [4 0 R 6 0 R] /V 5 0 R >>".to_owned()));
    objects.push((5, signature("/Name (Ana Lima)")));
    pdf.append(&objects);
    pdf.sign()?;
    assert_eq!(read(&pdf.bytes, None)?.len(), 1);
    Ok(())
}

#[test]
fn fields_nested_beyond_the_depth_limit_are_not_followed() -> TestResult {
    let nested = |levels: u32| -> Result<usize, Box<dyn Error>> {
        let mut pdf = Revisions::new();
        let mut objects = base("6 0 R");
        objects.push((5, signature("/Name (Ana Lima)")));
        for id in 6..6 + levels {
            objects.push((id, format!("<< /Kids [{} 0 R] >>", id + 1)));
        }
        objects.push((6 + levels, field("a", 5)));
        pdf.append(&objects);
        pdf.sign()?;
        Ok(read(&pdf.bytes, None)?.len())
    };
    assert_eq!(nested(8)?, 1);
    let too_deep = nested(200).err().and_then(|error| error.downcast::<OpenError>().ok());
    assert_matches!(
        too_deep.as_deref(),
        Some(OpenError::UnreadableSignatures),
        "onde a travessia não chegou pode haver uma assinatura"
    );
    Ok(())
}

/// O documento assinado com cada posição da tabela de referências sete bytes adiante.
fn signed_with_a_wrong_table() -> Result<Vec<u8>, Box<dyn Error>> {
    let mut bytes = signed_once()?.bytes;
    let text = String::from_utf8(bytes.clone())?;
    let table = text.rfind("\nxref\n").ok_or("a tabela")?;
    for (at, _) in text.match_indices(" 00000 n").filter(|(at, _)| *at > table) {
        let offset: usize = text.get(at - 10..at).ok_or("a posição")?.parse()?;
        bytes.splice(at - 10..at, format!("{:010}", offset + 7).into_bytes());
    }
    Ok(bytes)
}

#[test]
fn a_wrong_reference_table_does_not_hide_the_signature() -> TestResult {
    let signatures = read(&signed_with_a_wrong_table()?, None)?;
    let signers: Vec<_> = signatures.iter().map(|s| s.signer.as_deref()).collect();
    assert_eq!(signers, [Some("Ana Lima")]);
    assert_eq!(coverages(&signatures), [Coverage::WholeDocument]);
    Ok(())
}

#[test]
fn a_signature_that_cannot_be_reached_is_not_an_unsigned_document() -> TestResult {
    let text = String::from_utf8(signed_once()?.bytes)?;
    let without_value = text.replacen("\n5 0 obj\n", "\n5 0 ???\n", 1);
    assert_matches!(
        read(without_value.as_bytes(), None),
        Err(OpenError::UnreadableSignatures)
    );
    Ok(())
}

/// Duas assinaturas, e um defeito que alcança só uma delas.
#[test]
fn a_list_that_lost_a_signature_says_so() -> TestResult {
    let mut pdf = signed_once()?;
    let mut objects = base("4 0 R 6 0 R");
    objects.push((6, field("Assinatura2", 7)));
    objects.push((7, signature("/Name (Bruno Reis)")));
    pdf.append(&objects);
    pdf.sign()?;
    assert_eq!(read(&pdf.bytes, None)?.len(), 2);
    let text = String::from_utf8(pdf.bytes)?;
    for (lost, left) in [
        ("6 0 obj", "Ana Lima"),
        ("7 0 obj", "Ana Lima"),
        ("5 0 obj", "Bruno Reis"),
    ] {
        let damaged = text.replacen(&format!("\n{lost}\n"), "\n9 9 ???\n", 1);
        let signatures = signatures::read(damaged.as_bytes(), None)?;
        let signers: Vec<_> = signatures.found.iter().filter_map(|s| s.signer.as_deref()).collect();
        assert_eq!(signers, [left], "sem o {lost}");
        assert!(signatures.is_incomplete, "sem o {lost}, falta uma assinatura");
    }
    Ok(())
}

/// O valor da assinatura e os trechos que ela assina, só quando não há dúvida de quais são.
#[test]
fn the_seal_is_what_was_signed_and_nothing_else() -> TestResult {
    let signed = |entries: &str| -> Result<Revisions, Box<dyn Error>> {
        let mut pdf = Revisions::new();
        let mut objects = base("4 0 R");
        objects.push((4, field("Assinatura1", 5)));
        objects.push((5, signature(entries)));
        pdf.append(&objects);
        pdf.sign()?;
        Ok(pdf)
    };
    let seal_of = |bytes: &[u8]| -> Result<Seal, Box<dyn Error>> {
        let signatures = read(bytes, None)?;
        Ok(signatures.first().ok_or("a assinatura")?.seal.clone())
    };
    for (format, profile) in [
        ("adbe.pkcs7.detached", Profile::Pkcs7),
        ("ETSI.CAdES.detached", Profile::Cades),
    ] {
        let pdf = signed(&format!("/SubFilter /{format}"))?;
        let Seal::Detached(seal) = seal_of(&pdf.bytes)? else {
            return Err("há como conferir".into());
        };
        assert_eq!(seal.profile, profile);
        assert_eq!(seal.value(&pdf.bytes).as_deref(), Some(&[0x30, 0x82, 0x01, 0x00][..]));
        let text = String::from_utf8(pdf.bytes.clone())?;
        let (before, after) = text.split_once(VALUE).ok_or("o valor")?;
        assert_eq!(seal.signed(&pdf.bytes), [before.as_bytes(), after.as_bytes()]);
        assert_eq!(seal.value(b"%PDF-1.7"), None, "outro arquivo não tem o valor");
    }
    for format in ["adbe.pkcs7.sha1", "adbe.x509.rsa_sha1", "ETSI.RFC3161", "Outro"] {
        assert_eq!(
            seal_of(&signed(&format!("/SubFilter /{format}"))?.bytes)?,
            Seal::OtherFormat
        );
    }

    let stamp = signed("/Type /DocTimeStamp /SubFilter /adbe.pkcs7.detached")?;
    assert_eq!(
        seal_of(&stamp.bytes)?,
        Seal::OtherFormat,
        "um carimbo não diz quem assinou"
    );

    // O dicionário regravado depois, com o mesmo valor e outro motivo.
    let mut rewritten = signed("/SubFilter /adbe.pkcs7.detached /Reason (Aprovo)")?;
    let text = String::from_utf8(rewritten.bytes.clone())?;
    let start = text.find("5 0 obj\n").ok_or("o dicionário")? + "5 0 obj\n".len();
    let length = text
        .get(start..)
        .and_then(|rest| rest.find("\nendobj"))
        .ok_or("o fim")?;
    let dict = text.get(start..start + length).ok_or("o dicionário")?;
    rewritten.append(&[(5, dict.replace("Aprovo", "Recuso"))]);
    let signatures = read(&rewritten.bytes, None)?;
    assert_eq!(signatures.first().and_then(|s| s.reason.as_deref()), Some("Recuso"));
    assert_eq!(signatures.first().map(|s| &s.seal), Some(&Seal::Unsound));

    // O valor noutro lugar do dicionário, e os sinais dele do lado assinado.
    let whole = signed("/SubFilter /adbe.pkcs7.detached")?.bytes;
    let text = String::from_utf8(whole.clone())?;
    let renamed = text.replacen("/Contents", "/Contentz", 1);
    assert_eq!(seal_of(renamed.as_bytes())?, Seal::Unsound);
    let value = text.find(VALUE).ok_or("o valor")?;
    let inside = format!(
        "[{:010} {:010} {:010} {:010}]",
        0,
        value + 1,
        value + VALUE.len() - 1,
        whole.len() - value - VALUE.len() + 1
    );
    let range = text.find("/ByteRange ").ok_or("o /ByteRange")? + "/ByteRange ".len();
    let mut bytes = whole;
    bytes.splice(range..range + PLACEHOLDER.len(), inside.into_bytes());
    assert_eq!(coverages(&read(&bytes, None)?), [Coverage::WholeDocument]);
    assert_eq!(seal_of(&bytes)?, Seal::Unsound);
    Ok(())
}

/// O campo que só agrupa outros não diz o tipo, e há programa que lhe põe um texto vazio.
#[test]
fn a_text_value_is_not_a_lost_signature() -> TestResult {
    let mut pdf = Revisions::new();
    let mut objects = base("4 0 R 6 0 R");
    objects.push((4, field("Assinatura1", 5)));
    objects.push((5, signature("/Name (Ana Lima)")));
    objects.push((6, "<< /T (formulario1) /V () /Kids [7 0 R] >>".to_owned()));
    objects.push((7, "<< /T (nome) /FT /Tx /V (Ana) /Parent 6 0 R >>".to_owned()));
    pdf.append(&objects);
    pdf.sign()?;
    assert_eq!(read(&pdf.bytes, None)?.len(), 1);
    // O campo que se diz de assinatura é outra coisa.
    let text = String::from_utf8(pdf.bytes)?;
    let lost = text.replacen("/FT /Tx", "/FT/Sig", 1);
    assert!(signatures::read(lost.as_bytes(), None)?.is_incomplete);
    Ok(())
}

/// A gravação que assinou perdeu o campo, e a versão dele de antes, que a varredura acha, não
/// está assinada.
#[test]
fn the_older_version_of_a_lost_field_does_not_answer_for_it() -> TestResult {
    let mut pdf = Revisions::new();
    let mut objects = base("4 0 R");
    objects.push((4, "<< /FT /Sig /T (Assinatura1) >>".to_owned()));
    pdf.append(&objects);
    pdf.append(&[(4, field("Assinatura1", 5)), (5, signature("/Name (Ana Lima)"))]);
    pdf.sign()?;
    assert_eq!(read(&pdf.bytes, None)?.len(), 1);
    let at = String::from_utf8(pdf.bytes.clone())?
        .rfind("\n4 0 obj")
        .ok_or("o campo")?;
    pdf.bytes.splice(at..at + 8, *b"\n4 0 ???");
    assert_matches!(read(&pdf.bytes, None), Err(OpenError::UnreadableSignatures));
    Ok(())
}

/// O campo que o formulário não lista, ou lista de um jeito incomum, continua a ser um campo: os
/// outros leitores o acham pela anotação da página.
#[test]
fn a_field_is_found_however_it_is_declared() -> TestResult {
    let page = |entries: &str| format!("<< /Type /Page /Parent 2 0 R {entries} >>");
    let widget = "/Type /Annot /Subtype /Widget /Rect [9 9 99 40]";
    let cases = [
        (
            "fora da lista",
            "",
            page("/Annots [4 0 R]"),
            vec![(4, format!("<< {widget} /FT /Sig /T (a) /V 5 0 R >>"))],
        ),
        (
            "fora da lista, com o valor no pai",
            "",
            page("/Annots [4 0 R]"),
            vec![
                (4, format!("<< {widget} /Parent 6 0 R >>")),
                (6, "<< /FT /Sig /T (a) /V 5 0 R /Kids [4 0 R] >>".to_owned()),
            ],
        ),
        (
            "com o tipo só no filho",
            "4 0 R",
            page(""),
            vec![
                (4, "<< /T (a) /V 5 0 R /Kids [6 0 R] >>".to_owned()),
                (6, format!("<< {widget} /FT /Sig /Parent 4 0 R >>")),
            ],
        ),
        (
            "com o tipo por referência",
            "4 0 R",
            page(""),
            vec![
                (4, "<< /FT 6 0 R /T (a) /V 5 0 R >>".to_owned()),
                (6, "/Sig".to_owned()),
            ],
        ),
    ];
    for (case, fields, page, declared) in cases {
        let mut pdf = Revisions::new();
        let mut objects = base(fields);
        objects.retain(|(number, _)| *number != 3);
        objects.push((3, page));
        objects.extend(declared);
        objects.push((5, signature("/Name (Ana Lima)")));
        pdf.append(&objects);
        pdf.sign()?;
        let signers: Vec<_> = read(&pdf.bytes, None)?.into_iter().map(|s| s.signer).collect();
        assert_eq!(signers, [Some("Ana Lima".to_owned())], "{case}");
    }
    Ok(())
}

/// O formulário lido por inteiro diz quem assinou, mesmo que as páginas não caibam no que se
/// dispõe a ler.
#[test]
fn a_document_too_large_to_check_still_shows_its_signatures() -> TestResult {
    let mut pdf = Revisions::new();
    let widgets = "<</Subtype/Widget/FT/Tx/T(a)/Parent 9 0 R>>".repeat(200);
    let kids: Vec<_> = (100..3_100).map(|page| format!("{page} 0 R")).collect();
    let kids = kids.join(" ");
    let mut objects = base("4 0 R");
    objects.retain(|(number, _)| *number != 2);
    objects.push((2, format!("<< /Type /Pages /Kids [{kids}] /Count 3000 >>")));
    objects.push((4, field("Assinatura1", 5)));
    objects.push((5, signature("/Name (Ana Lima)")));
    objects.extend((100..3_100).map(|page| (page, format!("<< /Type /Page /Annots [{widgets}] >>"))));
    pdf.append(&objects);
    pdf.sign()?;
    let signatures = signatures::read(&pdf.bytes, None)?;
    assert_eq!(signatures.found.len(), 1);
    assert!(signatures.is_incomplete, "as páginas que faltam podem ter outra");
    let unsigned = String::from_utf8(pdf.bytes)?.replacen("/V 5 0 R", "/X 5 0 R", 1);
    assert_matches!(read(unsigned.as_bytes(), None), Err(OpenError::TooCostly));
    Ok(())
}

#[test]
fn a_signed_file_attached_to_a_document_does_not_sign_it() -> TestResult {
    let attached = String::from_utf8(signed_once()?.bytes)?;
    let mut pdf = Revisions::new();
    let mut objects = base("");
    objects.push((
        4,
        format!("<< /Length {} >>\nstream\n{attached}\nendstream", attached.len()),
    ));
    pdf.append(&objects);
    assert_eq!(read(&pdf.bytes, None)?, []);
    Ok(())
}

#[test]
fn long_texts_are_cut() -> TestResult {
    let mut pdf = Revisions::new();
    let mut objects = base("4 0 R");
    objects.push((4, field("a", 5)));
    objects.push((5, signature(&format!("/Reason ({})", "x".repeat(5_000)))));
    pdf.append(&objects);
    pdf.sign()?;
    let signatures = read(&pdf.bytes, None)?;
    let reason = signatures.first().and_then(|s| s.reason.as_deref()).ok_or("motivo")?;
    assert_eq!(reason.chars().count(), 301);
    assert!(reason.ends_with('…'));
    Ok(())
}

#[test]
fn a_protected_document_needs_the_password_to_show_its_signatures() -> TestResult {
    let mut doc = Document::load_mem(&signed_once()?.bytes)?;
    let file_id = Object::string_literal("0123456789abcdef");
    doc.trailer.set("ID", vec![file_id.clone(), file_id]);
    let state = EncryptionState::try_from(EncryptionVersion::V2 {
        document: &doc,
        owner_password: "dona",
        user_password: "segredo",
        key_length: 128,
        permissions: Permissions::all(),
    })?;
    doc.encrypt(&state)?;
    let mut bytes = Vec::new();
    doc.save_to(&mut bytes)?;

    assert_matches!(read(&bytes, None), Err(OpenError::PasswordRequired));
    assert_matches!(read(&bytes, Some("errada")), Err(OpenError::WrongPassword));
    let signatures = read(&bytes, Some("segredo"))?;
    assert_eq!(
        signatures.first().and_then(|s| s.signer.as_deref()),
        Some("Ana Lima"),
        "o nome sai decifrado"
    );
    Ok(())
}
