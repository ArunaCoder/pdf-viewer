import { describe, expect, it } from "vitest";

import { Panes } from "./panes";

/** A tela dividida entre `a`, à esquerda e em uso, e `b`. */
function divided(): Panes<string> {
  const panes = new Panes<string>();
  panes.use("a");
  panes.divide("b");
  return panes;
}

describe("quem está à mostra e quem manda", () => {
  it("sem divisão, só o documento em uso aparece", () => {
    const panes = new Panes<string>();
    expect(panes.shown()).toEqual([]);
    panes.use("a");
    panes.use("b");
    expect(panes.shown()).toEqual(["b"]);
    expect(panes.divided).toBe(false);
    expect(panes.beside).toBeNull();
    expect(panes.includes("a")).toBe(false);
  });

  it("dividir põe o outro à direita, e quem estava em uso continua mandando", () => {
    const panes = divided();
    expect(panes.shown()).toEqual(["a", "b"]);
    expect(panes.active).toBe("a");
    expect(panes.beside).toBe("b");
  });

  it("passar o uso ao que está ao lado não muda ninguém de lugar", () => {
    const panes = divided();
    panes.use("b");
    expect(panes.shown()).toEqual(["a", "b"]);
    expect(panes.active).toBe("b");
    expect(panes.beside).toBe("a");
  });

  it("o documento de fora toma o lugar do que está em uso, do lado em que ele estava", () => {
    const panes = divided();
    panes.use("c");
    expect(panes.shown()).toEqual(["c", "b"]);
    panes.use("b");
    panes.use("d");
    expect(panes.shown()).toEqual(["c", "d"]);
    expect(panes.active).toBe("d");
  });

  it("dividir de novo troca quem está ao lado", () => {
    const panes = divided();
    expect(panes.divide("c")).toBe(true);
    expect(panes.shown()).toEqual(["a", "c"]);
    panes.use("c");
    panes.divide("b");
    expect(panes.shown()).toEqual(["b", "c"]);
    expect(panes.active).toBe("c");
  });

  it("um documento não fica dos dois lados, e sem nenhum em uso não há o que dividir", () => {
    const panes = new Panes<string>();
    expect(panes.divide("a")).toBe(false);
    panes.use("a");
    expect(panes.divide("a")).toBe(false);
    expect(panes.divided).toBe(false);
  });

  it("desfazer a divisão deixa o que está em uso", () => {
    const panes = divided();
    panes.use("b");
    panes.unite();
    expect(panes.shown()).toEqual(["b"]);
  });

  it("fechar um dos dois deixa a tela para o outro, mandasse quem mandasse", () => {
    for (const closed of ["a", "b"]) {
      const panes = divided();
      panes.close(closed, "c");
      expect(panes.divided).toBe(false);
      expect(panes.active).toBe(closed === "a" ? "b" : "a");
    }
  });

  it("fechar uma aba fora da divisão não mexe nela; sem divisão, vem a vizinha", () => {
    const panes = divided();
    panes.close("c", "d");
    expect(panes.shown()).toEqual(["a", "b"]);
    panes.unite();
    panes.close("a", "d");
    expect(panes.active).toBe("d");
    panes.close("d", null);
    expect(panes.active).toBeNull();
  });

  it("a tela cheia mostra só o que está em uso, e a divisão espera por ela", () => {
    const panes = divided();
    expect(panes.shown(true)).toEqual(["a"]);
    panes.use("b");
    expect(panes.shown(true)).toEqual(["b"]);
    expect(panes.shown()).toEqual(["a", "b"]);
  });

  it("o documento recarregado fica no lugar do antigo, em uso ou ao lado", () => {
    const panes = divided();
    panes.replace("a", "a2");
    panes.replace("b", "b2");
    panes.replace("c", "c2");
    expect(panes.shown()).toEqual(["a2", "b2"]);
    expect(panes.active).toBe("a2");
  });

  it("sem documento nenhum, não há divisão", () => {
    const panes = divided();
    panes.use(null);
    expect(panes.shown()).toEqual([]);
    expect(panes.divided).toBe(false);
  });
});
