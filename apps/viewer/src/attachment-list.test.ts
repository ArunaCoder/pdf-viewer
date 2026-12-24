import { describe, expect, it } from "vitest";

import {
  type ContentHits,
  type ListRow,
  listRows,
  listStatus,
  type RowHit,
  type Sort,
  selectAll,
  selectRange,
} from "./attachment-list";
import type { Attachment } from "./ipc";

let nextId = 0;

function attachment(name: string, fields: Partial<Attachment> = {}): Attachment {
  nextId += 1;
  return {
    id: nextId,
    name,
    fileName: name,
    description: null,
    mimeType: null,
    declaredSize: null,
    created: null,
    modified: null,
    hasChecksum: false,
    relationship: null,
    origin: { kind: "document" },
    folder: [],
    kind: "other",
    imageType: null,
    open: { verdict: "free" },
    ...fields,
  };
}

const text = (row: ListRow): string =>
  row.kind === "folder" ? `[${row.path.join("/")} ${row.count}]` : row.attachment.name;

const rows = (attachments: Attachment[], query = "", sort: Sort = "document"): string[] =>
  listRows(attachments, { query, sort }).map(text);

describe("listRows", () => {
  it("filtra por nome, descrição, tipo e pasta, sem olhar acento nem caixa", () => {
    const list = [
      attachment("Petição inicial.docx"),
      attachment("a.xml", { description: "Nota da prestação" }),
      attachment("b.zip", { folder: ["Certidões"] }),
    ];
    expect(rows(list, "peticao INICIAL")).toEqual(["Petição inicial.docx"]);
    expect(rows(list, "prestacao")).toEqual(["a.xml"]);
    expect(rows(list, "certidoes")).toEqual(["[Certidões 1]", "b.zip"]);
    expect(rows(list, "xml"), "o tipo").toEqual(["a.xml"]);
    expect(rows(list, "nota zip"), "todas as palavras no mesmo anexo").toEqual([]);
    expect(rows(list, "  "), "só espaço não filtra").toHaveLength(4);
  });

  it("junta aos do nome os que têm o termo no conteúdo, com o trecho na linha", () => {
    const byName = attachment("limite.txt");
    const byContent = attachment("a.txt", { folder: ["Notas"] });
    const neither = attachment("b.txt");
    const excerpt = { before: "o ", match: "limite", after: "" };
    const found = { text: "1 ocorrência", page: null, excerpt };
    const none = { text: "nada", page: null, excerpt: null };
    const hits: ContentHits = new Map<number, RowHit>([
      [byName.id, none],
      [byContent.id, found],
      [neither.id, none],
    ]);
    const list = listRows([byName, byContent, neither], {
      query: "limite",
      sort: "document",
      hits,
    });
    expect(list.map(text)).toEqual(["limite.txt", "[Notas 1]", "a.txt"]);
    expect(list.map((row) => (row.kind === "folder" ? null : row.hit))).toEqual([
      none,
      null,
      found,
    ]);
  });

  it("ordena os números do nome como números, e o desconhecido fica no fim", () => {
    const list = [
      attachment("anexo 10.pdf", { declaredSize: 5, modified: "2024-05-02T10:00:00Z" }),
      attachment("anexo 9.pdf", { declaredSize: null, modified: "2024-05-02T10:00:00-03:00" }),
      attachment("Ábaco.xml", { declaredSize: 900, modified: "sem data" }),
    ];
    expect(rows(list)).toEqual(["anexo 10.pdf", "anexo 9.pdf", "Ábaco.xml"]);
    expect(rows(list, "", "name")).toEqual(["Ábaco.xml", "anexo 9.pdf", "anexo 10.pdf"]);
    expect(rows(list, "", "type")).toEqual(["anexo 9.pdf", "anexo 10.pdf", "Ábaco.xml"]);
    expect(rows(list, "", "size")).toEqual(["Ábaco.xml", "anexo 10.pdf", "anexo 9.pdf"]);
    expect(rows(list, "", "modified")).toEqual(["anexo 9.pdf", "anexo 10.pdf", "Ábaco.xml"]);
  });

  it("não muda a lista que recebeu", () => {
    const list = [attachment("b"), attachment("a")];
    listRows(list, { query: "", sort: "name" });
    expect(list.map(({ name }) => name)).toEqual(["b", "a"]);
  });

  it("põe cada pasta com os arquivos dela, a de fora antes das de dentro", () => {
    const list = [
      attachment("z.pdf", { folder: ["Contratos", "2023"] }),
      attachment("solto.txt"),
      attachment("b.pdf", { folder: ["Contratos"] }),
      attachment("n.xml", { folder: ["Atas"] }),
      attachment("a.pdf", { folder: ["Contratos"] }),
    ];
    expect(rows(list, "", "name")).toEqual([
      "solto.txt",
      "[Atas 1]",
      "n.xml",
      "[Contratos 2]",
      "a.pdf",
      "b.pdf",
      "[Contratos/2023 1]",
      "z.pdf",
    ]);
  });
});

describe("a seleção", () => {
  const shown = [5, 3, 8, 1];

  it("vai de um ao outro na ordem em que aparecem, nos dois sentidos", () => {
    const range = (from: number | null, to: number) => [
      ...selectRange(new Set([9]), shown, { from, to, on: true }),
    ];
    expect(range(null, 8)).toEqual([9, 8]);
    expect(range(3, 1)).toEqual([9, 3, 8, 1]);
    expect(range(1, 3)).toEqual([9, 3, 8, 1]);
    expect(range(42, 3), "o ponto de partida saiu da vista").toEqual([9, 3]);
    expect([...selectRange(new Set([5, 3, 9]), shown, { from: 5, to: 3, on: false })]).toEqual([9]);
  });

  it("marcar todos soma ao que já havia fora da vista", () => {
    expect([...selectAll(new Set([9]), [5, 3], true)]).toEqual([9, 5, 3]);
    expect([...selectAll(new Set([9, 5]), [5, 3], false)]).toEqual([9]);
  });

  it("diz quantos aparecem e quantos estão selecionados, inclusive fora do filtro", () => {
    const base = { total: 1280, shown: 1280, selected: 0, hidden: 0 };
    expect(listStatus(base)).toBe("");
    expect(listStatus({ ...base, shown: 12 })).toBe("12 de 1.280");
    expect(listStatus({ ...base, selected: 1 })).toBe("1 selecionado");
    expect(listStatus({ ...base, shown: 12, selected: 3, hidden: 2 })).toBe(
      "12 de 1.280 · 3 selecionados, 2 fora do filtro",
    );
  });
});
