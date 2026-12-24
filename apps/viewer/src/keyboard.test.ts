import { afterEach, describe, expect, it } from "vitest";

import { el } from "./dom";
import { focusOwnsKey } from "./reading-keys";
import { isTypingTarget } from "./typing-target";

afterEach(() => document.body.replaceChildren());

function input(type: string): HTMLInputElement {
  return el("input", { attrs: { type } });
}

describe("isTypingTarget", () => {
  it("reconhece onde se digita: campo de texto, área de texto e lista", () => {
    for (const type of ["text", "search", "password", "number", "date"]) {
      expect(isTypingTarget(input(type)), type).toBe(true);
    }
    expect(isTypingTarget(el("textarea"))).toBe(true);
    expect(isTypingTarget(el("select"))).toBe(true);
  });

  it("caixa de marcar, botão e o resto da página não recebem texto", () => {
    expect(isTypingTarget(input("checkbox"))).toBe(false);
    expect(isTypingTarget(input("radio"))).toBe(false);
    expect(isTypingTarget(el("button"))).toBe(false);
    expect(isTypingTarget(document.body)).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });
});

describe("focusOwnsKey", () => {
  const place = (node: HTMLElement): HTMLElement => {
    document.body.append(node);
    return node;
  };

  it("espaço é do botão, do link e da caixa de marcar; PageDown não", () => {
    for (const node of [el("button"), el("a", { attrs: { href: "#1" } }), input("checkbox")]) {
      place(node);
      expect(focusOwnsKey(node, "space"), node.tagName).toBe(true);
      expect(focusOwnsKey(node, "pagedown"), node.tagName).toBe(false);
    }
  });

  it("setas, Home e End são da lista, da árvore, das abas e do grupo de opções", () => {
    for (const role of ["listbox", "tree", "tablist", "menu", "radiogroup"]) {
      const child = el("button");
      place(el("div", { attrs: { role } }, [child]));
      for (const key of ["arrowdown", "home", "ctrl+end"]) {
        expect(focusOwnsKey(child, key), `${key} em ${role}`).toBe(true);
      }
    }
    expect(focusOwnsKey(place(el("button")), "arrowdown")).toBe(false);
  });

  it("letra solta só é atalho no documento ou sem foco em nada", () => {
    const inside = el("section", { attrs: { tabindex: "0" } });
    place(el("div", { class: "viewer-container" }, [inside]));
    expect(focusOwnsKey(inside, "n")).toBe(false);
    expect(focusOwnsKey(document.body, "n")).toBe(false);
    expect(focusOwnsKey(place(el("button")), "n")).toBe(true);
  });

  it("num campo de texto, toda tecla é do campo", () => {
    const field = place(input("text"));
    for (const key of ["n", "space", "pagedown", "home", "ctrl+a"]) {
      expect(focusOwnsKey(field, key), key).toBe(true);
    }
  });
});
