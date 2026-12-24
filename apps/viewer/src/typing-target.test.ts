import { describe, expect, it } from "vitest";

import { el } from "./dom";
import { isTypingTarget } from "./typing-target";

describe("isTypingTarget", () => {
  it("reconhece os campos que usam as letras", () => {
    for (const type of ["text", "search", "password", "number", "date"]) {
      expect(isTypingTarget(el("input", { attrs: { type } })), type).toBe(true);
    }
    expect(isTypingTarget(el("textarea"))).toBe(true);
    expect(isTypingTarget(el("select"))).toBe(true);
  });

  it("deixa os atalhos valerem em botão, caixa de seleção e no documento", () => {
    for (const type of ["checkbox", "radio", "button"]) {
      expect(isTypingTarget(el("input", { attrs: { type } })), type).toBe(false);
    }
    expect(isTypingTarget(el("button"))).toBe(false);
    expect(isTypingTarget(el("div"))).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });
});
