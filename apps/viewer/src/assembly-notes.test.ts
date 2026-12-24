import { describe, expect, it } from "vitest";

import {
  extractionNotes,
  extractionRefusal,
  type JoinState,
  joinNotes,
  joinRefusal,
  joinSummary,
  MAX_JOIN_BYTES,
  type PdfFacts,
} from "./assembly-notes";

const plain: PdfFacts = {
  pages: 10,
  encrypted: false,
  canAssemble: true,
  canPrint: true,
  dynamicForm: false,
  fields: false,
  scripts: false,
  signed: false,
  attachments: 0,
  outline: false,
  ownNumbers: false,
  hiddenLayers: false,
};

describe("extrair páginas", () => {
  it("do documento comum, nada a avisar", () => {
    expect(extractionRefusal(plain)).toBeNull();
    expect(extractionNotes(plain, 3, false)).toEqual([]);
  });

  it("o autor que não deixa montar é respeitado; o que só restringe a impressão, não impede", () => {
    expect(extractionRefusal({ ...plain, canAssemble: false })).toContain("não permite tirar");
    expect(extractionRefusal({ ...plain, canPrint: false })).toBeNull();
  });

  it("o formulário dinâmico só tem o aviso para extrair", () => {
    expect(extractionRefusal({ ...plain, dynamicForm: true })).toContain("Adobe Acrobat");
  });

  it("diz o que muda, e só o que muda", () => {
    const facts: PdfFacts = {
      ...plain,
      encrypted: true,
      signed: true,
      attachments: 2,
      outline: true,
      ownNumbers: true,
      scripts: true,
      hiddenLayers: true,
    };
    const notes = extractionNotes(facts, 3, true);
    expect(notes).toHaveLength(7);
    expect(notes.join("\n")).toContain("Os 2 anexos do documento vão junto, todos.");
    expect(notes.join("\n")).toContain("abre com a mesma senha");
    const whole = extractionNotes({ ...plain, outline: true }, plain.pages, false);
    expect(whole, "com todas as páginas, o sumário vai inteiro").toEqual([]);
  });

  it("sem senha, a proteção são as restrições do autor", () => {
    expect(extractionNotes({ ...plain, encrypted: true }, 1, false)).toEqual([
      "O arquivo novo mantém as restrições do autor.",
    ]);
  });
});

describe("juntar PDFs", () => {
  const ready = (facts: Partial<PdfFacts> = {}, size = 1000) => ({
    size,
    state: { kind: "ready", facts: { ...plain, ...facts } } satisfies JoinState,
  });
  const other = (state: JoinState, size = 1000) => ({ size, state });

  it("não recebe o que perderia a restrição do autor", () => {
    expect(joinRefusal(plain)).toBeNull();
    expect(joinRefusal({ ...plain, encrypted: true })).toBeNull();
    expect(joinRefusal({ ...plain, canAssemble: false })).toContain("não permite");
    expect(joinRefusal({ ...plain, canPrint: false })).toContain("restringe a impressão");
  });

  it("os campos só se misturam quando há formulário em mais de um", () => {
    expect(joinNotes([plain, { ...plain, fields: true }])).toEqual([]);
    const both = joinNotes([
      { ...plain, fields: true },
      { ...plain, fields: true },
    ]);
    expect(both.join()).toContain("viram um campo só");
  });

  it("cada aviso aparece uma vez, por mais arquivos que o peçam", () => {
    const facts: PdfFacts = { ...plain, signed: true, encrypted: true, ownNumbers: true };
    const notes = joinNotes([facts, facts, plain]);
    expect(notes).toHaveLength(3);
    expect(notes.join("\n")).toContain("não pede senha nem leva as restrições");
  });

  it("só junta de dois em diante, todos lidos e permitidos", () => {
    expect(joinSummary([])).toEqual({ text: "", isReady: false });
    expect(joinSummary([ready()]).isReady).toBe(false);
    expect(joinSummary([ready(), ready({ pages: 1 })])).toEqual({
      text: "O arquivo novo terá 11 páginas, de 2 arquivos.",
      isReady: true,
    });
    const blocking: Array<[JoinState, string]> = [
      [{ kind: "reading" }, "Lendo"],
      [{ kind: "locked", wasWrong: false }, "Falta a senha"],
      [{ kind: "refused", reason: "" }, "Tire da lista"],
    ];
    for (const [state, text] of blocking) {
      const summary = joinSummary([ready(), ready(), other(state)]);
      expect(summary.isReady, text).toBe(false);
      expect(summary.text).toContain(text);
    }
  });

  it("o que passa do limite é dito com os números", () => {
    const { text, isReady } = joinSummary([ready({}, MAX_JOIN_BYTES), ready({}, 1)]);
    expect(isReady).toBe(false);
    expect(text).toContain("512 MB");
  });
});
