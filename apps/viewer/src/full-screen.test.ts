import { describe, expect, it } from "vitest";

import { glanceText } from "./full-screen";

const reading = { page: 5, pageLabel: null, pages: 12, scale: 1.25 };

describe("a página e o zoom na tela cheia", () => {
  it("na leitura diz os dois; na apresentação, só a página", () => {
    expect(glanceText(reading, false)).toBe("Página 5 de 12 · 125%");
    expect(glanceText(reading, true)).toBe("5 de 12");
  });

  it("o número que o documento dá à página vem antes da posição", () => {
    expect(glanceText({ ...reading, pageLabel: "iii" }, false)).toBe("Página iii (5 de 12) · 125%");
  });
});
