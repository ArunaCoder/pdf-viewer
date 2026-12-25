import { describe, expect, it } from "vitest";

import {
  batchNotice,
  integrityNote,
  missingNote,
  nameList,
  openedPdfsNotice,
  relationshipLabel,
  reportNotice,
  riskNote,
  savedNotice,
} from "./attachment-notes";
import type { Attachment, AttachmentListing, Integrity, SavedBatch, SavedReport } from "./ipc";

function attachment(open: Attachment["open"]): Attachment {
  return {
    id: 0,
    name: "nota.xml",
    fileName: "nota.xml",
    description: null,
    mimeType: null,
    declaredSize: null,
    created: null,
    modified: null,
    hasChecksum: false,
    relationship: null,
    origin: { kind: "document" },
    folder: [],
    kind: "text",
    imageType: null,
    open,
  };
}

describe("integrityNote", () => {
  it("não chama de seguro nem de íntegro o que só confere com o próprio PDF", () => {
    const { suspect, text } = integrityNote({ status: "checksum_matches" });
    expect(suspect).toBe(false);
    expect(text).toContain("Isso não diz quem fez o arquivo nem se ele é seguro");
    expect(text).not.toMatch(/íntegr/i);
    expect(integrityNote({ status: "size_matches" }).text).toContain("não pôde ser conferido");
  });

  it("alerta em tudo o que está danificado ou não é o declarado", () => {
    const suspect: Integrity[] = [
      { status: "size_mismatch", declared: 10, actual: 4096 },
      { status: "checksum_mismatch" },
      { status: "damaged" },
    ];
    expect(suspect.map((verdict) => integrityNote(verdict).suspect)).toEqual([true, true, true]);
    expect(integrityNote({ status: "not_declared" }).suspect).toBe(false);
  });

  it("mostra os bytes quando os dois tamanhos arredondam para o mesmo texto", () => {
    const far = integrityNote({ status: "size_mismatch", declared: 10, actual: 4096 });
    expect(far.text).toContain("declara 10 B, e o arquivo tem 4 KB");
    const close = integrityNote({
      status: "size_mismatch",
      declared: 2_000_000,
      actual: 2_000_001,
    });
    expect(close.text).toContain("declara 2000000 bytes, e o arquivo tem 2000001 bytes");
  });
});

describe("avisos depois de salvar", () => {
  const saved = {
    path: "D:\\nota.xml",
    place: 1,
    marked: true,
    integrity: { status: "not_declared" },
  } as const;

  it("é só sucesso quando não há o que avisar", () => {
    expect(savedNotice(attachment({ verdict: "free" }), saved)).toEqual({
      kind: "success",
      text: "Anexo salvo em D:\\nota.xml",
    });
  });

  it("avisa do arquivo danificado e do que pode executar código", () => {
    const damaged = savedNotice(attachment({ verdict: "free" }), {
      ...saved,
      integrity: { status: "damaged" },
    });
    expect(damaged.kind).toBe("warning");
    expect(damaged.text).toMatch(/^Anexo salvo em D:\\nota\.xml\. O arquivo está danificado/);
    expect(savedNotice(attachment({ verdict: "blocked" }), saved).text).toContain(
      "pode executar código",
    );
  });

  it("só fala da marca que faltou quando o tipo pede cuidado", () => {
    const unmarked = { ...saved, marked: false };
    expect(savedNotice(attachment({ verdict: "free" }), unmarked).kind).toBe("success");
    const risky = attachment({ verdict: "confirm", risk: "archive" });
    expect(savedNotice(risky, unmarked).text).toContain("não vai avisar antes de abrir");
  });

  it("resume o lote, com o que ficou de fora, o que falhou e o que está danificado", () => {
    const batch: SavedBatch = {
      folder: "D:\\notas",
      place: 1,
      saved: 3,
      skipped: 0,
      suspect: [],
      unmarked: 0,
      failed: [],
    };
    expect(batchNotice(batch)).toEqual({ kind: "success", text: "3 anexos salvos em D:\\notas" });
    expect(batchNotice({ ...batch, saved: 1, skipped: 2 })).toEqual({
      kind: "success",
      text: "1 anexo salvo em D:\\notas; 2 arquivos que podem executar código ficaram de fora",
    });
    const failed = [{ name: "a.xml", error: { code: "io", message: "disk" } }] as const;
    const troubled = batchNotice({ ...batch, saved: 0, suspect: ["b.pdf"], failed: [...failed] });
    expect(troubled).toEqual({
      kind: "warning",
      text: "Nenhum anexo foi salvo. Não foi possível salvar: a.xml. Danificados ou diferentes do que o PDF declara: b.pdf.",
    });
  });
});

describe("avisos do que se faz com vários", () => {
  const report: SavedReport = {
    path: "D:\\relação.csv",
    place: 1,
    listed: 12,
    unread: [],
    incomplete: false,
  };

  it("a relação lida inteira é só sucesso", () => {
    expect(reportNotice(report)).toEqual({
      kind: "success",
      text: "Relação de 12 anexos salva em D:\\relação.csv",
    });
    expect(reportNotice({ ...report, listed: 1 }).text).toContain("Relação de 1 anexo salva");
  });

  it("a relação diz o que ficou sem resumo e que pode faltar anexo nela", () => {
    const notice = reportNotice({ ...report, unread: ["a.zip", "b.xml"], incomplete: true });
    expect(notice.kind).toBe("warning");
    expect(notice.text).toContain("Sem SHA-256, com o motivo na relação: a.zip, b.xml.");
    expect(notice.text).toContain("pode estar incompleta");
  });

  it("dos PDFs em abas, diz quantos abriram de quantos e quais estão danificados", () => {
    expect(openedPdfsNotice(1, 1, []).text).toBe("1 PDF aberto em aba");
    expect(openedPdfsNotice(3, 3, []).text).toBe("3 PDFs abertos em abas");
    expect(openedPdfsNotice(1, 3, [])).toEqual({
      kind: "success",
      text: "1 de 3 PDFs abertos em abas",
    });
    expect(openedPdfsNotice(2, 2, ["ata.pdf"])).toEqual({
      kind: "warning",
      text: "2 PDFs abertos em abas. Danificados ou diferentes do que o PDF declara: ata.pdf.",
    });
  });
});

describe("nameList", () => {
  it("lista os primeiros e conta o resto", () => {
    expect(nameList(["a", "b"])).toBe("a, b");
    expect(nameList(["a", "b", "c", "d", "e", "f", "g"])).toBe("a, b, c, d, e e mais 2");
  });
});

describe("missingNote", () => {
  const whole: AttachmentListing = {
    attachments: [],
    unreadable: [],
    incomplete: false,
    portfolio: false,
    openPanel: false,
    initialId: null,
  };

  it("só fala do que falta quando a leitura ficou pela metade", () => {
    expect(missingNote(whole)).toBeNull();
    expect(missingNote({ ...whole, incomplete: true })).toContain("pode ter anexos que não");
    const partial = { ...whole, attachments: [attachment({ verdict: "free" })], incomplete: true };
    expect(missingNote(partial)).toContain("pode estar incompleta");
    // O PDF que passa dos limites de leitura pode estar perfeito.
    expect(missingNote(partial)).not.toContain("danificad");
  });
});

describe("relationshipLabel", () => {
  it("traduz o que o padrão define, cala o que não diz nada e mostra o resto como veio", () => {
    expect(relationshipLabel("Source")).toBe("Arquivo de origem");
    expect(relationshipLabel("Unspecified")).toBeNull();
    expect(relationshipLabel(null)).toBeNull();
    expect(relationshipLabel("ACME_Anexo")).toBe("ACME_Anexo");
    expect(relationshipLabel("constructor"), "nome herdado de objeto").toBe("constructor");
  });
});

describe("riskNote", () => {
  it("explica cada tipo que pede confirmação", () => {
    for (const risk of ["web_page", "archive", "office", "windows_feature"] as const) {
      expect(riskNote(risk).type.length).toBeGreaterThan(0);
      expect(riskNote(risk).reason).toMatch(/\.$/);
    }
  });
});
