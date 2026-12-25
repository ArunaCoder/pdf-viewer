import { describe, expect, it } from "vitest";

import type { DocumentNotes, DocumentPreview } from "./ipc";
import { type Reading, Refused, readDocument, readText } from "./searchable-text";

const breathe = async (): Promise<void> => undefined;

function read(fileName: string, content: string | number[], mimeType: string | null = null) {
  const bytes =
    typeof content === "string" ? new TextEncoder().encode(content) : new Uint8Array(content);
  return readText({ fileName, mimeType }, bytes.buffer as ArrayBuffer, breathe);
}

const textOf = async (...file: Parameters<typeof read>): Promise<string | undefined> =>
  (await read(...file)).pages[0];

const gapsOf = async (...file: Parameters<typeof read>): Promise<string[]> =>
  (await read(...file)).gaps.map(({ kind }) => kind);

const refusal = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => null,
    (error: unknown) => (error instanceof Refused ? error.reason : error),
  );

describe("o texto de um anexo para a busca", () => {
  it("lê o texto simples na codificação em que ele está", async () => {
    expect(await textOf("a.txt", "Ação\r\nde\rcobrança")).toBe("Ação\nde\ncobrança");
    expect(await textOf("a.txt", [0x41, 0xe7, 0xe3, 0x6f])).toBe("Ação");
    expect(await textOf("a.txt", "contri\u00adbuinte\u200b")).toBe("contribuinte");
  });

  it("troca os códigos pelas letras, conforme o formato", async () => {
    const letters = "Jo&#227;o &amp; Jos&#xE9; &lt;1&gt;";
    expect(await textOf("nota.xml", `<x>${letters}</x>`)).toBe("<x>João & José <1></x>");
    expect(await textOf("nota.dat", letters, "application/xml; charset=utf-8")).toBe(
      "João & José <1>",
    );
    expect(await textOf("a.json", String.raw`{"a":"Jo\u00e3o\/Jos\u00E9\n"}`)).toBe(
      '{"a":"João/José\n"}',
    );
    expect(await textOf("a.txt", "&#227;"), "num texto comum, vale o que está escrito").toBe(
      "&#227;",
    );
  });

  it("um código nunca se parte no corte do texto comprido", async () => {
    for (const before of [499_990, 499_995, 499_999]) {
      const text = await textOf("a.xml", `${"x".repeat(before)}&#227;${"y".repeat(50)}`);
      expect(text?.slice(before, before + 2), `com o código em ${before}`).toBe("ãy");
    }
  });

  it("da página da web, lê o que ela mostra", async () => {
    const page = `<!DOCTYPE html><html><head><title>Edital</title><style>.a{}</style></head>
      <body><script>var senha = "x";</script>
      <p>Prefei<b>tura</b> de&nbsp;S&atilde;o   Paulo</p><p>Objeto</p>
      <table><tr><td>CNPJ</td><td>12.345</td></tr></table>
      <input value="preenchido"><input type="hidden" value="oculto">
      <img alt="brasão" src="data:image/png;base64,${"A".repeat(300)}"></body></html>`;
    const lines = ["Edital", "Prefeitura de São Paulo", "Objeto", "CNPJ", "12.345"];
    const text = [...lines, "preenchido", "brasão"].join("\n");
    expect(await textOf("a.html", page)).toBe(text);
    expect(await textOf("a.txt", page), "ainda que o nome diga outra coisa").toBe(text);
    expect(await refusal(read("a.htm", "x".repeat(2_000_001)))).toBe("too_large");
    expect(await refusal(read("a.htm", "<p><img src='folha.png'></p>"))).toBe("no_text");
  });

  it("a página cheia de espaços custa o tamanho dela, e não o quadrado dele", async () => {
    const gap = " ".repeat(120_000);
    const page = `<input value="a${gap}b"><p>c</p>`;
    const start = performance.now();
    expect(await textOf("a.html", page)).toBe(`a${gap}b\nc`);
    expect(performance.now() - start).toBeLessThan(1500);
  });

  it("não procura no que não sabe ler", async () => {
    expect(await refusal(read("a.txt", String.raw`{\rtf1 Jo\'e3o}`))).toBe("unsupported");
    expect(await refusal(read("a.eml", "Subject: x"))).toBe("unsupported");
    expect(await refusal(read("a.txt", [0x41, 0, 0x42, 0]))).toBe("encoding");
  });

  it("diz que buscou só em parte quando as letras podem não ser as que se veem", async () => {
    expect(await gapsOf("a.txt", "Ação")).toEqual([]);
    expect(await gapsOf("a.csv", "Jo&atilde;o")).toEqual(["coded_letters"]);
    expect(await gapsOf("a.txt", [0xe7, 0x20, 0xc3, 0xa7])).toEqual(["mixed_encoding"]);
  });
});

describe("o texto de um documento para a busca", () => {
  function readWith(text: string, notes: Partial<DocumentNotes> = {}): Reading {
    const preview: DocumentPreview = {
      format: "odt",
      headers: [],
      blocks: [
        {
          type: "paragraph",
          role: { kind: "body" },
          marker: null,
          align: "start",
          inlines: [{ type: "text", text, marks: [] }],
        },
      ],
      footers: [],
      footnotes: [],
      images: [],
      notes: { hasMacros: false, trackedChanges: false, omitted: [], truncated: false, ...notes },
    };
    return readDocument(preview);
  }

  it("conta o que a prévia deixou de fora, menos o que não tem texto", () => {
    expect(readWith("Contrato")).toEqual({ pages: ["Contrato\n"], paged: false, gaps: [] });
    const omitted = [
      { kind: "image" as const, count: 2 },
      { kind: "comment" as const, count: 1 },
    ];
    expect(readWith("Contrato", { omitted, truncated: true, trackedChanges: true }).gaps).toEqual([
      { kind: "truncated" },
      { kind: "left_out", what: ["comment"] },
      { kind: "revisions" },
    ]);
  });

  it("o que só tem imagem não foi buscado", async () => {
    const work = Promise.resolve().then(() => readWith("  "));
    expect(await refusal(work)).toBe("no_text");
  });
});
