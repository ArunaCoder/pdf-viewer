import { describe, expect, it } from "vitest";

import {
  attachmentMeta,
  countLabel,
  formatBytes,
  formatIsoDate,
  formatPdfDate,
  formatZoom,
  originLabel,
  splitFileName,
  typeLabel,
} from "./format";
import type { Attachment } from "./ipc";

function attachment(overrides: Partial<Attachment>): Attachment {
  return {
    id: 0,
    name: "nota.xml",
    fileName: overrides.name ?? "nota.xml",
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
    open: { verdict: "free" },
    ...overrides,
  };
}

describe("formatBytes", () => {
  it("usa a maior unidade abaixo de 1024, com vírgula decimal", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1023)).toBe("1023 B");
    expect(formatBytes(1536)).toBe("1,5 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5 MB");
    expect(formatBytes(3.25 * 1024 ** 3)).toBe("3,3 GB");
  });

  it("não inventa tamanho para valor inválido", () => {
    expect(formatBytes(-1)).toBe("—");
    expect(formatBytes(Number.NaN)).toBe("—");
  });
});

describe("formatIsoDate", () => {
  it("formata a data do núcleo e recusa a que não é data", () => {
    expect(formatIsoDate("2024-03-09T14:05:00")).toBe("09/03/2024, 14:05");
    expect(formatIsoDate("não é data")).toBeNull();
    expect(formatIsoDate(null)).toBeNull();
  });
});

describe("rótulos de anexo", () => {
  it("conta no singular e no plural", () => {
    expect(countLabel(1, "anexo", "anexos")).toBe("1 anexo");
    expect(countLabel(0, "anexo", "anexos")).toBe("0 anexos");
  });

  it("diz onde o anexo está preso", () => {
    expect(originLabel({ kind: "document" })).toBe("Documento");
    expect(originLabel({ kind: "page", number: 4 })).toBe("Página 4");
  });

  it("usa a extensão curta como tipo, e o rótulo do tipo na falta dela", () => {
    expect(typeLabel(attachment({ name: "fatura.xml" }))).toBe("XML");
    expect(typeLabel(attachment({ name: "LEIA-ME", kind: "text" }))).toBe("Texto");
    expect(typeLabel(attachment({ name: "x.extensaolonga", kind: "other" }))).toBe("Arquivo");
    expect(typeLabel(attachment({ name: ".bashrc", kind: "other" }))).toBe("Arquivo");
  });

  it("tira o tipo do nome que vai ao disco, e não do que o PDF mostra", () => {
    const shown = attachment({ name: "fatura.pdf.exe  ", fileName: "fatura.pdf.exe" });
    expect(typeLabel(shown)).toBe("EXE");
  });

  it("monta a linha de metadados só com o que existe", () => {
    expect(
      attachmentMeta(attachment({ declaredSize: 2048, origin: { kind: "page", number: 2 } })),
    ).toBe("XML · 2 KB · Página 2");
    expect(attachmentMeta(attachment({}))).toBe("XML · Documento");
  });
});

describe("splitFileName", () => {
  it("deixa a extensão no fim, com um pouco do radical", () => {
    expect(splitFileName("relatorio-anual.pdf")).toEqual(["relatorio-a", "nual.pdf"]);
    expect(splitFileName("a.pdf")).toEqual(["", "a.pdf"]);
    expect(splitFileName("LEIA-ME")).toEqual(["LEI", "A-ME"]);
    expect(splitFileName(".gitignore")).toEqual([".gitig", "nore"]);
  });

  it("não parte um caractere ao meio, e limita a extensão que se repete no fim", () => {
    expect(splitFileName("fotos-👩‍👩‍👧é1.png")).toEqual(["fotos", "-👩‍👩‍👧é1.png"]);
    const [head, tail] = splitFileName(`nome.${"x".repeat(200)}`);
    expect(tail.length).toBeLessThan(20);
    expect(head + tail).toBe(`nome.${"x".repeat(200)}`);
  });
});

describe("formatZoom", () => {
  it("arredonda para porcentagem inteira", () => {
    expect(formatZoom(1)).toBe("100%");
    expect(formatZoom(1.2549)).toBe("125%");
  });
});

describe("formatPdfDate", () => {
  it("sem fuso no arquivo, a hora é a que ele diz, em qualquer computador", () => {
    const parsed = new Date(Date.UTC(2026, 2, 2, 14, 30));
    expect(formatPdfDate("D:20260302143000", parsed)).toContain("14:30");
  });

  it("com fuso, vale o instante, na hora deste computador", () => {
    const parsed = new Date(Date.UTC(2026, 2, 2, 17, 30));
    const local = parsed.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
    expect(formatPdfDate("D:20260302143000-03'00'", parsed)).toContain(local);
  });

  it("data que o pdf.js não entendeu não vira data", () => {
    expect(formatPdfDate("ontem", null)).toBeNull();
  });
});
