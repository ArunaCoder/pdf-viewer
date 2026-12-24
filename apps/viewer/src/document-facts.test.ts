import { describe, expect, it } from "vitest";

import { declaredStandards, languageName, permissionFacts, restricts } from "./document-facts";

const FLAGS = {
  PRINT: 4,
  MODIFY_CONTENTS: 8,
  COPY: 16,
  MODIFY_ANNOTATIONS: 32,
  FILL_INTERACTIVE_FORMS: 256,
  ASSEMBLE: 1024,
  PRINT_HIGH_QUALITY: 2048,
};
const ALL = new Set(Object.values(FLAGS));

const without = (...flags: number[]): Set<number> =>
  new Set([...ALL].filter((flag) => !flags.includes(flag)));

const answers = (allowed: Set<number>): Record<string, string | null> =>
  Object.fromEntries(permissionFacts(allowed, FLAGS));

describe("permissionFacts", () => {
  it("distingue proibir de imprimir e permitir só o rascunho", () => {
    expect(answers(ALL).Imprimir).toBe("Permitido");
    expect(answers(without(FLAGS.PRINT_HIGH_QUALITY)).Imprimir).toBe("Só em baixa qualidade");
    expect(answers(without(FLAGS.PRINT)).Imprimir, "a qualidade sozinha não permite").toBe(
      "Não permitido",
    );
  });

  it("quem pode comentar pode preencher", () => {
    expect(answers(without(FLAGS.FILL_INTERACTIVE_FORMS))["Preencher formulário"]).toBe(
      "Permitido",
    );
    const neither = without(FLAGS.FILL_INTERACTIVE_FORMS, FLAGS.MODIFY_ANNOTATIONS);
    expect(answers(neither)["Preencher formulário"]).toBe("Não permitido");
  });

  it("a cifra que permite tudo não é restrição", () => {
    expect(restricts(ALL, FLAGS)).toBe(false);
    expect(restricts(without(FLAGS.COPY), FLAGS)).toBe(true);
    expect(restricts(without(FLAGS.PRINT_HIGH_QUALITY), FLAGS)).toBe(true);
  });
});

const NONE = { archive: null, accessible: null, press: null };

// O XMP em si se testa no navegador, em `e2e/properties.spec.ts`: o DOM simulado daqui não acha
// elemento por namespace.
describe("declaredStandards", () => {
  it("sem metadados, vale só o PDF/X do dicionário, e pelo nome exato", () => {
    expect(declaredStandards(null, undefined)).toEqual(NONE);
    expect(declaredStandards("  ", undefined)).toEqual(NONE);
    expect(declaredStandards(null, "PDF/X-1a:2001")).toEqual({ ...NONE, press: "PDF/X-1a" });
    expect(declaredStandards(null, "PDF/X-4 certificado pelo fabricante")).toEqual(NONE);
  });

  it("os metadados com DTD não são lidos", () => {
    const entities = '<!DOCTYPE a [<!ENTITY b "c">]><a/>';
    expect(declaredStandards(entities, undefined)).toBe("unreadable");
  });
});

describe("languageName", () => {
  it("diz o idioma por extenso, e o código que não reconhece como ele veio", () => {
    expect(languageName("pt-BR")).toBe("português (Brasil)");
    expect(languageName("")).toBeNull();
    expect(languageName(undefined)).toBeNull();
    expect(languageName("isto não é um código")).toBe("isto não é um código");
  });
});
