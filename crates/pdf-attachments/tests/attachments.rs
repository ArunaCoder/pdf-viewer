//! O índice de anexos contra PDFs montados para cada caso: os três caminhos de anexo, as
//! defesas contra PDF hostil e a decifragem.

mod support;

use std::assert_matches;
use std::fmt::Write as _;

use lopdf::{Dictionary, EncryptionState, EncryptionVersion, Object, ObjectId, Permissions, dictionary};
use md5::{Digest as _, Md5};
use pdf_attachments::kind::FileKind;
use pdf_attachments::{
    AttachmentId, AttachmentIndex, ExtractError, ExtractLimits, INDEX_SLACK_BYTES, Integrity, OpenError, Origin,
    Presentation, UnreadableReason,
};
use support::{FileParams, PdfBuilder, TestResult, literal, save, utf16};

/// O veredito de cada anexo, na ordem da lista.
fn verdicts(index: &AttachmentIndex, source: &[u8]) -> Result<Vec<Integrity>, ExtractError> {
    index
        .attachments()
        .map(|attachment| {
            Ok(index
                .extract(source, attachment.id, ExtractLimits::default())?
                .integrity)
        })
        .collect()
}

fn names(index: &AttachmentIndex) -> Vec<&str> {
    index.attachments().map(|attachment| attachment.name.as_str()).collect()
}

fn md5(bytes: &[u8]) -> [u8; 16] {
    Md5::digest(bytes).into()
}

fn first(index: &AttachmentIndex) -> Result<AttachmentId, &'static str> {
    index
        .attachments()
        .next()
        .map(|attachment| attachment.id)
        .ok_or("o índice deveria ter um anexo")
}

#[test]
fn a_pdf_without_attachments_has_an_empty_index() -> TestResult {
    let index = AttachmentIndex::open(&PdfBuilder::with_pages(2).build()?, None)?;
    assert_eq!(index.attachments().len(), 0);
    assert!(index.unreadable().is_empty());
    assert!(!index.is_incomplete(), "nada faltou: o PDF não tem anexos mesmo");
    assert_eq!(index.presentation(), Presentation::default());
    Ok(())
}

#[test]
fn the_name_tree_attachments_are_listed_with_their_metadata() -> TestResult {
    let csv = b"data;valor\n2024-03-09;10\n";
    let mut pdf = PdfBuilder::with_pages(1);
    pdf.attach(
        "planilha de custos.csv",
        csv,
        &FileParams {
            mime: Some("text/csv"),
            size: Some(i64::try_from(csv.len())?),
            checksum: Some(md5(csv)),
            created: Some("D:20240309140500-03'00'"),
            modified: Some("D:20240310"),
            ..FileParams::default()
        },
    );
    pdf.attach("relatório.pdf", b"%PDF-1.4 fake", &FileParams::default());
    let bytes = pdf.build()?;
    let index = AttachmentIndex::open(&bytes, None)?;

    let listed: Vec<_> = index.attachments().collect();
    let [planilha, relatorio] = listed.as_slice() else {
        return Err("deveria haver dois anexos".into());
    };
    assert_eq!(planilha.name, "planilha de custos.csv");
    assert_eq!(
        planilha.mime_type.as_deref(),
        Some("text/csv"),
        "o `#2F` do nome PDF volta a ser `/`"
    );
    assert_eq!(planilha.declared_size, Some(u64::try_from(csv.len())?));
    assert_eq!(
        planilha.created.map(|date| date.to_iso8601()).as_deref(),
        Some("2024-03-09T14:05:00-03:00")
    );
    assert_eq!(
        planilha.modified.map(|date| date.to_iso8601()).as_deref(),
        Some("2024-03-10T00:00:00")
    );
    assert!(planilha.has_checksum);
    assert_eq!(planilha.origin, Origin::Document);
    assert_eq!(planilha.kind(), FileKind::Text);
    assert_eq!(relatorio.name, "relatório.pdf", "o `/UF` em UTF-16 vence o `/F`");
    assert_eq!(relatorio.kind(), FileKind::Pdf);

    let extracted = index.extract(&bytes, planilha.id, ExtractLimits::default())?;
    assert_eq!(extracted.bytes, csv);
    assert_eq!(extracted.integrity, Integrity::ChecksumMatches);
    Ok(())
}

#[test]
fn compressed_attachments_are_extracted_decompressed() -> TestResult {
    let content = "linha repetida para comprimir\n".repeat(500);
    let mut pdf = PdfBuilder::with_pages(1);
    pdf.attach(
        "log.txt",
        content.as_bytes(),
        &FileParams {
            compress: true,
            ..FileParams::default()
        },
    );
    let bytes = pdf.build()?;
    assert!(bytes.len() < content.len(), "o stream foi gravado comprimido");

    let index = AttachmentIndex::open(&bytes, None)?;
    let extracted = index.extract(&bytes, first(&index)?, ExtractLimits::default())?;
    assert_eq!(extracted.bytes, content.as_bytes());
    assert_eq!(extracted.integrity, Integrity::NotDeclared);
    Ok(())
}

#[test]
fn a_cyclic_name_tree_is_walked_once_and_terminates() -> TestResult {
    let mut pdf = PdfBuilder::with_pages(1);
    let stream_a = pdf.embedded_stream(b"a", &FileParams::default());
    let stream_b = pdf.embedded_stream(b"b", &FileParams::default());
    let spec_a = pdf.filespec(dictionary! { "UF" => utf16("a.txt") }, Some(stream_a));
    let spec_b = pdf.filespec(dictionary! { "UF" => utf16("b.txt") }, Some(stream_b));
    let doc = pdf.doc_mut();
    let root_id = doc.new_object_id();
    let leaf = doc
        .add_object(dictionary! { "Names" => vec![literal("b.txt"), spec_b.into()], "Kids" => vec![root_id.into()] });
    doc.objects.insert(
        root_id,
        Object::Dictionary(dictionary! { "Names" => vec![literal("a.txt"), spec_a.into()], "Kids" => vec![leaf.into(), root_id.into()] }),
    );
    pdf.set_catalog("Names", dictionary! { "EmbeddedFiles" => root_id });

    let index = AttachmentIndex::open(&pdf.build()?, None)?;
    assert_eq!(names(&index), ["a.txt", "b.txt"]);
    Ok(())
}

#[test]
fn file_annotations_are_attached_to_their_page() -> TestResult {
    let mut pdf = PdfBuilder::with_pages(3);
    let stream = pdf.embedded_stream(b"assinatura", &FileParams::default());
    let spec = pdf.filespec(dictionary! { "F" => literal("assinatura.p7s") }, Some(stream));
    pdf.annotate(2, spec, Some(utf16("Assinatura digital do signatário")));
    let index = AttachmentIndex::open(&pdf.build()?, None)?;

    let attachment = index.get(first(&index)?).ok_or("anexo listado")?;
    assert_eq!(attachment.origin, Origin::Page { number: 2 });
    assert_eq!(attachment.name, "assinatura.p7s");
    assert_eq!(
        attachment.description.as_deref(),
        Some("Assinatura digital do signatário"),
        "o `/Contents` descreve"
    );
    Ok(())
}

#[test]
fn a_file_cited_by_two_paths_is_listed_once() -> TestResult {
    let mut pdf = PdfBuilder::with_pages(1);
    let stream = pdf.embedded_stream(
        b"<Invoice/>",
        &FileParams {
            mime: Some("text/xml"),
            ..FileParams::default()
        },
    );
    let spec = pdf.filespec(
        dictionary! { "UF" => utf16("factur-x.xml"), "AFRelationship" => "Data", "Desc" => literal("Fatura") },
        Some(stream),
    );
    pdf.add_to_tree("factur-x.xml", spec);
    pdf.set_catalog("AF", vec![spec.into()]);
    pdf.annotate(1, spec, None);
    let index = AttachmentIndex::open(&pdf.build()?, None)?;

    assert_eq!(index.attachments().len(), 1);
    let attachment = index.get(first(&index)?).ok_or("anexo listado")?;
    assert_eq!(
        attachment.origin,
        Origin::Document,
        "a primeira origem — a árvore — fica"
    );
    assert_eq!(attachment.relationship.as_deref(), Some("Data"));
    assert_eq!(attachment.description.as_deref(), Some("Fatura"));
    Ok(())
}

#[test]
fn associated_files_of_the_catalog_and_pages_are_found() -> TestResult {
    let mut pdf = PdfBuilder::with_pages(2);
    let doc_stream = pdf.embedded_stream(b"fonte", &FileParams::default());
    let doc_spec = pdf.filespec(dictionary! { "UF" => utf16("fonte.docx") }, Some(doc_stream));
    pdf.set_catalog("AF", vec![doc_spec.into()]);
    let page_stream = pdf.embedded_stream(b"dados", &FileParams::default());
    let page_spec = pdf.filespec(dictionary! { "UF" => utf16("dados.json") }, Some(page_stream));
    let mut doc = pdf.finish();
    let page_id = *doc.get_pages().get(&2).ok_or("página 2")?;
    doc.get_dictionary_mut(page_id)?.set("AF", vec![page_spec.into()]);

    let index = AttachmentIndex::open(&save(&mut doc)?, None)?;
    let listed: Vec<_> = index
        .attachments()
        .map(|attachment| (attachment.name.as_str(), attachment.origin))
        .collect();
    assert_eq!(
        listed,
        [
            ("fonte.docx", Origin::Document),
            ("dados.json", Origin::Page { number: 2 })
        ]
    );
    Ok(())
}

#[test]
fn the_name_falls_back_from_uf_to_f_to_tree_key_to_a_numbered_default() -> TestResult {
    let mut pdf = PdfBuilder::with_pages(1);
    let streams: Vec<_> = (0..3)
        .map(|n| pdf.embedded_stream(&[n], &FileParams::default()))
        .collect();
    let [first_stream, second_stream, third_stream] = streams.as_slice() else {
        return Err("três streams".into());
    };
    let with_path = pdf.filespec(
        dictionary! { "F" => literal("C:\\Docs\\sub/nota.xml") },
        Some(*first_stream),
    );
    let keyed = pdf.filespec(Dictionary::new(), Some(*second_stream));
    let nameless = pdf.filespec(Dictionary::new(), Some(*third_stream));
    pdf.add_to_tree("C:\\Docs\\sub/nota.xml", with_path);
    pdf.add_to_tree("chave-da-arvore.bin", keyed);
    pdf.set_catalog("AF", vec![nameless.into()]);
    let index = AttachmentIndex::open(&pdf.build()?, None)?;

    assert_eq!(names(&index), ["nota.xml", "chave-da-arvore.bin", "anexo 3"]);
    Ok(())
}

#[test]
fn files_that_are_not_embedded_are_reported_as_unreadable() -> TestResult {
    let mut pdf = PdfBuilder::with_pages(1);
    let external = pdf.filespec(dictionary! { "F" => literal("\\\\servidor\\contrato.docx") }, None);
    pdf.add_to_tree("contrato.docx", external);
    let broken = pdf.filespec(
        dictionary! { "UF" => utf16("quebrado.zip"), "EF" => dictionary! { "F" => 999 } },
        None,
    );
    pdf.add_to_tree("quebrado.zip", broken);
    let index = AttachmentIndex::open(&pdf.build()?, None)?;

    assert_eq!(index.attachments().len(), 0);
    let reasons: Vec<_> = index
        .unreadable()
        .iter()
        .map(|item| (item.name.as_deref(), item.reason))
        .collect();
    assert_eq!(
        reasons,
        [
            (Some("contrato.docx"), UnreadableReason::NotEmbedded),
            (Some("quebrado.zip"), UnreadableReason::MissingStream)
        ]
    );
    Ok(())
}

#[test]
fn a_wrong_size_or_checksum_is_reported_without_failing_the_extraction() -> TestResult {
    let mut pdf = PdfBuilder::with_pages(1);
    pdf.attach(
        "tamanho.txt",
        b"12345",
        &FileParams {
            size: Some(9),
            ..FileParams::default()
        },
    );
    pdf.attach(
        "hash.txt",
        b"12345",
        &FileParams {
            checksum: Some(md5(b"outro")),
            ..FileParams::default()
        },
    );
    let bytes = pdf.build()?;
    let index = AttachmentIndex::open(&bytes, None)?;

    assert_eq!(
        verdicts(&index, &bytes)?,
        [
            Integrity::SizeMismatch { declared: 9, actual: 5 },
            Integrity::ChecksumMismatch
        ]
    );
    Ok(())
}

#[test]
fn the_checksum_decides_when_there_is_one() -> TestResult {
    let content = b"conteudo";
    let digest = md5(content);
    let hex = digest
        .iter()
        .fold(String::new(), |hex, byte| format!("{hex}{byte:02X}"));
    let mut pdf = PdfBuilder::with_pages(1);
    let params = |checksum, size| FileParams {
        size,
        checksum,
        ..FileParams::default()
    };
    pdf.attach("certo.txt", content, &params(Some(digest), Some(3)));
    pdf.attach("zerado.txt", content, &params(Some([0; 16]), None));
    pdf.attach("so-tamanho.txt", content, &params(None, Some(8)));
    let stream = pdf.embedded_stream(content, &FileParams::default());
    let doc = pdf.doc_mut();
    let size = doc.add_object(8);
    let params = dictionary! { "CheckSum" => literal(&hex), "Size" => size };
    doc.get_object_mut(stream)?.as_stream_mut()?.dict.set("Params", params);
    let spec = pdf.filespec(dictionary! { "UF" => utf16("hexadecimal.txt") }, Some(stream));
    pdf.add_to_tree("hexadecimal.txt", spec);
    let bytes = pdf.build()?;
    let index = AttachmentIndex::open(&bytes, None)?;

    assert_eq!(
        verdicts(&index, &bytes)?,
        [
            Integrity::ChecksumMatches,
            Integrity::NotDeclared,
            Integrity::SizeMatches,
            Integrity::ChecksumMatches
        ],
        "o MD5 vence o tamanho errado, e o campo zerado não é declaração"
    );
    let sizes: Vec<_> = index.attachments().map(|attachment| attachment.declared_size).collect();
    assert_eq!(
        sizes,
        [Some(3), None, Some(8), Some(8)],
        "o tamanho por referência se lê"
    );
    Ok(())
}

#[test]
fn the_same_content_under_two_names_is_two_attachments() -> TestResult {
    let mut pdf = PdfBuilder::with_pages(1);
    let stream = pdf.embedded_stream(b"igual", &FileParams::default());
    for name in ["contrato-a.txt", "contrato-b.txt"] {
        let spec = pdf.filespec(dictionary! { "UF" => utf16(name) }, Some(stream));
        pdf.add_to_tree(name, spec);
    }
    let nameless = pdf.filespec(Dictionary::new(), Some(stream));
    pdf.set_catalog("AF", vec![nameless.into()]);
    let index = AttachmentIndex::open(&pdf.build()?, None)?;
    assert_eq!(
        names(&index),
        ["contrato-a.txt", "contrato-b.txt"],
        "a citação sem nome é a de um arquivo já listado"
    );
    Ok(())
}

#[test]
fn a_dangling_stream_key_does_not_hide_the_good_one() -> TestResult {
    let mut pdf = PdfBuilder::with_pages(1);
    let stream = pdf.embedded_stream(b"certo", &FileParams::default());
    let missing = pdf.doc_mut().new_object_id();
    let spec = pdf.filespec(
        dictionary! { "UF" => utf16("nota.txt"), "EF" => dictionary! { "UF" => missing, "F" => stream } },
        None,
    );
    pdf.add_to_tree("nota.txt", spec);
    let bytes = pdf.build()?;
    let index = AttachmentIndex::open(&bytes, None)?;
    let extracted = index.extract(&bytes, first(&index)?, ExtractLimits::default())?;
    assert_eq!(extracted.bytes, b"certo");
    assert!(index.unreadable().is_empty());
    Ok(())
}

#[test]
fn a_list_that_could_not_be_followed_says_so() -> TestResult {
    let mut pdf = PdfBuilder::with_pages(1);
    let missing = pdf.doc_mut().new_object_id();
    pdf.set_catalog("Names", dictionary! { "EmbeddedFiles" => missing });
    let index = AttachmentIndex::open(&pdf.build()?, None)?;
    assert_eq!(index.attachments().len(), 0);
    assert!(
        index.is_incomplete(),
        "uma lista vazia aqui não quer dizer \"nenhum anexo\""
    );

    let mut pdf = PdfBuilder::with_pages(1);
    let stream = pdf.embedded_stream(b"a", &FileParams::default());
    let spec = pdf.filespec(dictionary! { "UF" => utf16("a.txt") }, Some(stream));
    let doc = pdf.doc_mut();
    let lost_leaf = doc.new_object_id();
    let leaf = doc.add_object(dictionary! { "Names" => vec![literal("a.txt"), spec.into()] });
    let tree = dictionary! { "Kids" => vec![leaf.into(), lost_leaf.into()] };
    pdf.set_catalog("Names", dictionary! { "EmbeddedFiles" => tree });
    let index = AttachmentIndex::open(&pdf.build()?, None)?;
    assert_eq!(names(&index), ["a.txt"], "o que se lê aparece");
    assert!(index.is_incomplete(), "e a parte perdida é dita");
    Ok(())
}

#[test]
fn a_deleted_annotation_is_not_a_missing_attachment() -> TestResult {
    let pdf = PdfBuilder::with_pages(1);
    let mut doc = pdf.finish();
    let missing = doc.new_object_id();
    let page_id = *doc.get_pages().get(&1).ok_or("página 1")?;
    doc.get_dictionary_mut(page_id)?.set("Annots", vec![missing.into()]);
    let index = AttachmentIndex::open(&save(&mut doc)?, None)?;
    assert!(!index.is_incomplete());
    Ok(())
}

#[test]
fn a_plain_path_is_an_external_file() -> TestResult {
    let mut pdf = PdfBuilder::with_pages(1);
    pdf.set_catalog("AF", vec![literal("pasta/externo.txt")]);
    let index = AttachmentIndex::open(&pdf.build()?, None)?;
    let reasons: Vec<_> = index
        .unreadable()
        .iter()
        .map(|item| (item.name.as_deref(), item.reason))
        .collect();
    assert_eq!(reasons, [(Some("externo.txt"), UnreadableReason::NotEmbedded)]);
    assert!(!index.is_incomplete());
    Ok(())
}

#[test]
fn files_associated_with_an_annotation_are_found() -> TestResult {
    let mut pdf = PdfBuilder::with_pages(1);
    let stream = pdf.embedded_stream(b"dados", &FileParams::default());
    let spec = pdf.filespec(dictionary! { "UF" => utf16("dados.csv") }, Some(stream));
    let mut doc = pdf.finish();
    let annotation = doc.add_object(dictionary! { "Subtype" => "Square", "AF" => vec![spec.into()] });
    let page_id = *doc.get_pages().get(&1).ok_or("página 1")?;
    doc.get_dictionary_mut(page_id)?.set("Annots", vec![annotation.into()]);
    let index = AttachmentIndex::open(&save(&mut doc)?, None)?;
    assert_eq!(names(&index), ["dados.csv"]);
    Ok(())
}

/// Um `/AF` partilhado por todas as páginas custaria páginas × citações se fosse percorrido
/// em cada uma; a lista citada além do teto se declara incompleta.
#[test]
fn repeated_citations_do_not_multiply_the_work() -> TestResult {
    let mut pdf = PdfBuilder::with_pages(400);
    let external = pdf.filespec(dictionary! { "F" => literal("externo.txt") }, None);
    let mut doc = pdf.finish();
    let shared = doc.add_object(Object::Array(vec![external.into(); 40_000]));
    for page_id in doc.get_pages().into_values() {
        doc.get_dictionary_mut(page_id)?.set("AF", shared);
    }
    let index = AttachmentIndex::open(&save(&mut doc)?, None)?;
    assert_eq!(index.unreadable().len(), 1);
    assert!(!index.is_incomplete(), "a mesma lista conta uma vez");

    let mut pdf = PdfBuilder::with_pages(1);
    let external = pdf.filespec(dictionary! { "F" => literal("externo.txt") }, None);
    pdf.set_catalog("AF", vec![external.into(); 60_000]);
    let index = AttachmentIndex::open(&pdf.build()?, None)?;
    assert_eq!(index.unreadable().len(), 1);
    assert!(index.is_incomplete(), "a leitura parou no teto de citações");
    Ok(())
}

/// Os bytes de texto que a lista guarda.
fn listed_text_bytes(index: &AttachmentIndex) -> usize {
    let of = |text: &Option<String>| text.as_ref().map_or(0, String::len);
    let attachments = index.attachments().map(|attachment| {
        attachment.name.len()
            + of(&attachment.description)
            + of(&attachment.mime_type)
            + of(&attachment.relationship)
            + attachment.folder.iter().map(String::len).sum::<usize>()
    });
    attachments.sum::<usize>() + index.unreadable().iter().map(|item| of(&item.name)).sum::<usize>()
}

/// Um texto citado por referência existe uma vez no arquivo, e na lista cada anexo leva uma
/// cópia dele.
#[test]
fn a_text_cited_by_every_attachment_does_not_multiply_in_memory() -> TestResult {
    /// Põe no PDF o anexo de número dado, citando o texto de um dos lugares possíveis.
    type Cite = fn(&mut PdfBuilder, ObjectId, usize);
    const CITATIONS: usize = 1_000;
    // O que um anexo só pode ter de texto: ele entra inteiro, mesmo sendo o último que cabe.
    const ONE_ITEM_BYTES: usize = 256 * 1024;

    let cites: [(&str, Cite); 5] = [
        ("descrição", |pdf, text, n| {
            let stream = pdf.embedded_stream(&n.to_be_bytes(), &FileParams::default());
            let spec = pdf.filespec(dictionary! { "Desc" => text }, Some(stream));
            pdf.add_to_tree("anexo.txt", spec);
        }),
        ("nome", |pdf, text, n| {
            let stream = pdf.embedded_stream(&n.to_be_bytes(), &FileParams::default());
            let spec = pdf.filespec(dictionary! { "UF" => text }, Some(stream));
            pdf.add_to_tree("anexo.txt", spec);
        }),
        ("nome de arquivo externo", |pdf, text, n| {
            let spec = pdf.filespec(dictionary! { "UF" => text }, None);
            pdf.annotate(n + 1, spec, None);
        }),
        ("texto da anotação", |pdf, text, n| {
            let stream = pdf.embedded_stream(&n.to_be_bytes(), &FileParams::default());
            let spec = pdf.filespec(Dictionary::new(), Some(stream));
            pdf.annotate(n + 1, spec, Some(text.into()));
        }),
        ("pasta do portfólio", |pdf, text, n| {
            if n == 0 {
                let doc = pdf.doc_mut();
                let folder = doc.add_object(dictionary! { "ID" => 1, "Name" => text });
                let root = doc.add_object(dictionary! { "ID" => 0, "Child" => folder });
                pdf.set_catalog("Collection", dictionary! { "Folders" => root });
            }
            let stream = pdf.embedded_stream(&n.to_be_bytes(), &FileParams::default());
            let spec = pdf.filespec(dictionary! { "UF" => literal("anexo.txt") }, Some(stream));
            pdf.add_to_tree("<1>anexo.txt", spec);
        }),
    ];
    for (place, cite) in cites {
        let mut pdf = PdfBuilder::with_pages(CITATIONS);
        let text = pdf.doc_mut().add_object(literal(&"x".repeat(128 * 1024)));
        for n in 0..CITATIONS {
            cite(&mut pdf, text, n);
        }
        let bytes = pdf.build()?;
        let index = AttachmentIndex::open(&bytes, None)?;

        let listed = index.attachments().len() + index.unreadable().len();
        let text_bytes = listed_text_bytes(&index);
        assert!(
            text_bytes <= bytes.len() + INDEX_SLACK_BYTES + ONE_ITEM_BYTES,
            "{place}: {listed} itens com {text_bytes} bytes de texto, num PDF de {}",
            bytes.len()
        );
        assert!(listed > 100, "{place}: o que coube no orçamento continua na lista");
        assert!(index.is_incomplete(), "{place}: e o que ficou de fora é dito");
    }
    Ok(())
}

/// Sem `/Length`, o conteúdo vai até o `endstream` seguinte: vários streams que dividem o
/// mesmo fim repetem os bytes uns dos outros. O índice guarda onde cada um está, e não os
/// bytes, e por isso todos cabem nele.
#[test]
fn streams_that_share_an_end_are_all_listed() -> TestResult {
    const STREAMS: usize = 300;
    const SHARED_BYTES: usize = 256 * 1024;

    let mut names = String::new();
    for n in 0..STREAMS {
        write!(names, "(k{n}) << /F (arquivo {n}.txt) /EF << /F {} 0 R >> >> ", n + 4)?;
    }
    let mut objects = vec![
        format!("<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles << /Names [{names}] >> >> >>\nendobj"),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj".to_owned(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 9 9] >>\nendobj".to_owned(),
    ];
    objects.resize(objects.len() + STREAMS, "<< >>\nstream\nx".to_owned());
    let mut pdf = "%PDF-1.7\n".to_owned();
    let mut offsets = String::new();
    for (n, object) in (1..).zip(&objects) {
        writeln!(offsets, "{:010} 00000 n ", pdf.len())?;
        writeln!(pdf, "{n} 0 obj\n{object}")?;
    }
    writeln!(pdf, "{}\nendstream\nendobj", "z".repeat(SHARED_BYTES))?;
    let table = pdf.len();
    let size = objects.len() + 1;
    writeln!(pdf, "xref\n0 {size}\n0000000000 65535 f \n{offsets}")?;
    writeln!(
        pdf,
        "trailer\n<< /Size {size} /Root 1 0 R >>\nstartxref\n{table}\n%%EOF"
    )?;
    let index = AttachmentIndex::open(pdf.as_bytes(), None)?;

    assert_eq!(index.attachments().len(), STREAMS);
    assert!(!index.is_incomplete());
    for attachment in index.attachments() {
        let content = index.extract(pdf.as_bytes(), attachment.id, ExtractLimits::default())?;
        assert!(content.bytes.len() > SHARED_BYTES, "{}", attachment.name);
    }
    Ok(())
}

#[test]
fn a_portfolio_exposes_folders_and_the_first_file() -> TestResult {
    let mut pdf = PdfBuilder::with_pages(1);
    for (key, name) in [
        ("<0>capa.pdf", "capa.pdf"),
        ("<2>nota.xml", "nota.xml"),
        ("<9>solto.txt", ""),
    ] {
        let stream = pdf.embedded_stream(key.as_bytes(), &FileParams::default());
        let entries = if name.is_empty() {
            Dictionary::new()
        } else {
            dictionary! { "UF" => utf16(name) }
        };
        let spec = pdf.filespec(entries, Some(stream));
        pdf.add_to_tree(key, spec);
    }
    let doc = pdf.doc_mut();
    let root = doc.new_object_id();
    let year = doc.new_object_id();
    let month = doc.add_object(dictionary! { "ID" => 2, "Name" => utf16("Março"), "Parent" => year, "Next" => year });
    doc.objects.insert(
        year,
        dictionary! { "ID" => 1, "Name" => literal("2024"), "Child" => month }.into(),
    );
    doc.objects
        .insert(root, dictionary! { "ID" => 0, "Child" => year }.into());
    pdf.set_catalog(
        "Collection",
        dictionary! { "View" => "T", "D" => literal("<2>nota.xml"), "Folders" => root },
    );
    let index = AttachmentIndex::open(&pdf.build()?, None)?;

    let listed: Vec<_> = index
        .attachments()
        .map(|attachment| (attachment.name.as_str(), attachment.folder.join("/")))
        .collect();
    assert_eq!(
        listed,
        [
            ("capa.pdf", String::new()),
            ("nota.xml", "2024/Março".to_owned()),
            ("<9>solto.txt", String::new())
        ],
        "a pasta que não existe não apaga parte do nome"
    );
    assert_eq!(
        index.presentation(),
        Presentation {
            is_portfolio: true,
            opens_panel: true,
            initial: Some(AttachmentId::new(1))
        }
    );
    Ok(())
}

#[test]
fn the_document_says_whether_the_panel_opens() -> TestResult {
    let opens = |entries: Vec<(&str, Object)>| -> Result<bool, Box<dyn std::error::Error>> {
        let mut pdf = PdfBuilder::with_pages(1);
        for (key, value) in entries {
            pdf.set_catalog(key, value);
        }
        Ok(AttachmentIndex::open(&pdf.build()?, None)?.presentation().opens_panel)
    };
    let hidden: Object = dictionary! { "View" => "H" }.into();
    assert!(opens(vec![("PageMode", "UseAttachments".into())])?);
    assert!(!opens(vec![("PageMode", "UseOutlines".into())])?);
    assert!(!opens(vec![("Collection", hidden.clone())])?);
    assert!(opens(vec![
        ("Collection", hidden),
        ("PageMode", "UseAttachments".into())
    ])?);
    Ok(())
}

#[test]
fn only_the_real_size_counts_against_the_limit() -> TestResult {
    let mut pdf = PdfBuilder::with_pages(1);
    let content = b"pequeno de verdade";
    pdf.attach(
        "mentira.bin",
        content,
        &FileParams {
            size: Some(10_000),
            ..FileParams::default()
        },
    );
    let bytes = pdf.build()?;
    let index = AttachmentIndex::open(&bytes, None)?;
    let id = first(&index)?;
    let extracted = index.extract(&bytes, id, ExtractLimits { max_bytes: 1_000 })?;
    assert_eq!(extracted.bytes, content, "o tamanho declarado é só um número");
    assert_eq!(
        extracted.integrity,
        Integrity::SizeMismatch {
            declared: 10_000,
            actual: u64::try_from(content.len())?
        }
    );
    let result = index.extract(&bytes, id, ExtractLimits { max_bytes: 5 });
    assert_matches!(result, Err(ExtractError::TooLarge { limit: 5 }));
    Ok(())
}

#[test]
fn a_decompression_bomb_is_stopped_at_the_limit() -> TestResult {
    let bomb = vec![0_u8; 8 * 1024 * 1024];
    let mut pdf = PdfBuilder::with_pages(1);
    pdf.attach(
        "zeros.bin",
        &bomb,
        &FileParams {
            compress: true,
            ..FileParams::default()
        },
    );
    let bytes = pdf.build()?;
    assert!(bytes.len() < 100 * 1024, "8 MiB de zeros cabem em poucos KB");

    let index = AttachmentIndex::open(&bytes, None)?;
    let result = index.extract(&bytes, first(&index)?, ExtractLimits { max_bytes: 1024 * 1024 });
    assert_matches!(result, Err(ExtractError::TooLarge { .. }));
    Ok(())
}

#[test]
fn an_id_from_elsewhere_is_an_unknown_attachment() -> TestResult {
    let bytes = PdfBuilder::with_pages(1).build()?;
    let index = AttachmentIndex::open(&bytes, None)?;
    let result = index.extract(&bytes, AttachmentId::new(7), ExtractLimits::default());
    assert_matches!(result, Err(ExtractError::UnknownAttachment(id)) if id == AttachmentId::new(7));
    Ok(())
}

#[test]
fn bytes_that_are_not_a_pdf_are_malformed() {
    assert_matches!(
        AttachmentIndex::open(b"PK\x03\x04 isto e um zip", None),
        Err(OpenError::Malformed)
    );
}

fn encrypted_pdf(user_password: &str) -> Result<Vec<u8>, Box<dyn std::error::Error>> {
    let mut pdf = PdfBuilder::with_pages(1);
    pdf.attach(
        "segredo.txt",
        b"conteudo sigiloso",
        &FileParams {
            compress: true,
            ..FileParams::default()
        },
    );
    let mut doc = pdf.finish();
    let state = EncryptionState::try_from(EncryptionVersion::V2 {
        document: &doc,
        owner_password: "dono",
        user_password,
        key_length: 128,
        permissions: Permissions::all(),
    })?;
    doc.encrypt(&state)?;
    save(&mut doc)
}

#[test]
fn a_user_password_is_required_and_checked() -> TestResult {
    let bytes = encrypted_pdf("abre-te")?;
    assert_matches!(AttachmentIndex::open(&bytes, None), Err(OpenError::PasswordRequired));
    assert_matches!(
        AttachmentIndex::open(&bytes, Some("errada")),
        Err(OpenError::WrongPassword)
    );

    let index = AttachmentIndex::open(&bytes, Some("abre-te"))?;
    let attachment = index.get(first(&index)?).ok_or("anexo listado")?;
    assert_eq!(attachment.name, "segredo.txt", "o nome cifrado foi decifrado");
    let extracted = index.extract(&bytes, attachment.id, ExtractLimits::default())?;
    assert_eq!(extracted.bytes, b"conteudo sigiloso");
    Ok(())
}

#[test]
fn an_empty_user_password_opens_without_asking() -> TestResult {
    let bytes = encrypted_pdf("")?;
    let index = AttachmentIndex::open(&bytes, None)?;
    let extracted = index.extract(&bytes, first(&index)?, ExtractLimits::default())?;
    assert_eq!(extracted.bytes, b"conteudo sigiloso");
    Ok(())
}
