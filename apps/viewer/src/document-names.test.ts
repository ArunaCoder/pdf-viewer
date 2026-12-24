import { describe, expect, it } from "vitest";

import { distinctNames, folderOf, splitName } from "./document-names";

describe("nome dividido para o corte no meio", () => {
  it("deixa à vista o fim, que é o que distingue os parecidos", () => {
    expect(splitName("NF-000114.pdf")).toEqual({ start: "NF-00", end: "0114", extension: ".pdf" });
    expect(splitName("Contrato 2.PDF")).toEqual({
      start: "Contra",
      end: "to 2",
      extension: ".PDF",
    });
  });

  it("não divide o nome curto", () => {
    expect(splitName("ata.pdf")).toEqual({ start: "ata", end: "", extension: ".pdf" });
    expect(splitName(".pdf")).toEqual({ start: "", end: "", extension: ".pdf" });
  });

  it("não separa a letra do acento, nem perde nada do nome", () => {
    const decomposed = "Declaração".normalize("NFD");
    const { start, end } = splitName(decomposed);
    expect(end).toBe("ação".normalize("NFD"));
    expect(start + end).toBe(decomposed);
  });
});

describe("nomes que se repetem", () => {
  it("ganham a pasta, e só eles", () => {
    expect(
      distinctNames([
        { name: "contrato.pdf", folder: "C:\\Processos\\12" },
        { name: "ata.pdf", folder: "C:\\Processos\\12" },
        { name: "contrato.pdf", folder: "E:\\" },
        { name: "contrato.pdf", folder: null },
      ]),
    ).toEqual(["contrato.pdf (12)", "ata.pdf", "contrato.pdf (E:)", "contrato.pdf (anexo)"]);
  });

  it("a pasta sai do caminho do arquivo", () => {
    expect(folderOf("C:\\Processos\\12\\ata.pdf")).toBe("C:\\Processos\\12");
  });
});
