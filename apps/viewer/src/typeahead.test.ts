import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Typeahead, typeaheadIndex } from "./typeahead";

describe("o item que o texto escolhe", () => {
  const labels = ["abrir pdf…", "propriedades", "pares a esquerda", "tela cheia"];

  it("a mesma letra anda entre os que começam com ela", () => {
    expect(typeaheadIndex(labels, 0, "p")).toBe(1);
    expect(typeaheadIndex(labels, 1, "p")).toBe(2);
    expect(typeaheadIndex(labels, 2, "pp")).toBe(1);
  });

  it("a palavra crescendo continua no item em que já está", () => {
    expect(typeaheadIndex(labels, 1, "pr")).toBe(1);
    expect(typeaheadIndex(labels, 1, "pa")).toBe(2);
  });

  it("sem nenhum que comece assim, não escolhe", () => {
    expect(typeaheadIndex(labels, 0, "z")).toBe(-1);
  });
});

describe("as letras digitadas em sequência", () => {
  const labels = ["Capítulo 1", "Capítulo 2", "Índice"];

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("juntam-se numa palavra, sem acento, e recomeçam depois de uma pausa", () => {
    const typeahead = new Typeahead();
    let at = 2;
    for (const letter of "capitulo 2") at = typeahead.next(letter, labels, at);
    expect(at).toBe(1);
    expect(typeahead.typing).toBe(true);
    vi.advanceTimersByTime(1000);
    expect(typeahead.typing).toBe(false);
    expect(typeahead.next("i", labels, at)).toBe(2);
  });
});
