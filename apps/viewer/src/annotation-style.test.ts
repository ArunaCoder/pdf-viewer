import { describe, expect, it } from "vitest";

import { channels, colorName, unprintable } from "./annotation-style";

describe("cores das anotações", () => {
  it("lê os canais da cor", () => {
    expect(channels("#ff8001")).toEqual([255, 128, 1]);
  });

  it("dá nome à cor da paleta, com maiúsculas ou não, e só a ela", () => {
    expect(colorName("highlight", "#FFEC5C")).toBe("Amarelo");
    expect(colorName("highlight", "#d41111")).toBeNull();
  });
});

describe("texto que outro leitor pode não mostrar", () => {
  it("aceita os acentos, as aspas e as quebras de linha", () => {
    expect(unprintable("Atenção: “prazo” — 50 € …\nJoão nº 5 §2º")).toEqual([]);
  });

  it("aponta, uma vez cada, o que a fonte padrão não tem", () => {
    expect(unprintable("Ω ≥ 5 Ω 🙂")).toEqual(["Ω", "≥", "🙂"]);
  });
});
