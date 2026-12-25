import { describe, expect, it } from "vitest";

import { distinctNames, fittedName, folderOf } from "./document-names";

/** O nome num lugar em que cabem `room` letras, todas da mesma largura. */
const inside = (room: number, name: string): string =>
  fittedName(name, (text) => (text.match(/\P{M}/gu) ?? []).length <= room);

describe("nome na largura que ele tem", () => {
  it("inteiro quando cabe, e a extensão é a primeira a sair", () => {
    expect(inside(9, "parecer.pdf")).toBe("parecer");
    expect(inside(11, "parecer.pdf")).toBe("parecer.pdf");
  });

  it("o corte no meio deixa no fim palavras inteiras, encostadas nas reticências", () => {
    expect(inside(18, "relatorio-anual-de-gestao.pdf")).toBe("relatorio-a…gestao");
    expect(inside(18, "contrato-de-financiamento-interno-2026.pdf")).toBe("contrato-de-f…2026");
    expect(inside(16, "Contrato de locação (2).PDF")).toBe("Contrato de…(2)");
    expect(inside(16, "relatorio_anual_final_v2.pdf")).toBe("relator…final_v2");
  });

  it("a palavra do fim que é longa demais dá o lugar ao começo do nome", () => {
    expect(inside(18, "contrato-de-financiamento.pdf")).toBe("contrato-de-finan…");
  });

  it("o fim de um número comprido fica à vista: é nele que os parecidos diferem", () => {
    const first = inside(18, "NFe35200114200166000187550010000000114.pdf");
    const second = inside(18, "NFe35200114200166000187550010000000115.pdf");
    expect(first).toBe("NFe35200114…000114");
    expect(second).not.toBe(first);
  });

  it("não separa a letra do acento dela", () => {
    const decomposed = "Instruções complementares".normalize("NFD");
    expect(inside(9, decomposed)).toBe("Instruçõ…".normalize("NFD"));
  });
});

describe("nome do tamanho que o autor do PDF quis", () => {
  it.each([
    ["de letras", `${"a".repeat(60_000)}.${"b".repeat(60_000)}!`, `${"a".repeat(17)}…`],
    ["de espaços", `a${" ".repeat(60_000)}b c`, "a…c"],
  ])("custa o tamanho dele, e não o quadrado dele: %s", (_, name, expected) => {
    const start = performance.now();
    expect(fittedName(name, (text) => text.length <= 18)).toBe(expected);
    expect(performance.now() - start).toBeLessThan(500);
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
