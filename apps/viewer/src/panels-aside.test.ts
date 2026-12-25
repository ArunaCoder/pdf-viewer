import { describe, expect, it } from "vitest";

import { PanelsAside } from "./panels-aside";

const OPEN = { sidebarOpen: true, drawerOpen: true };
const CLOSED = { sidebarOpen: false, drawerOpen: false };

describe("os painéis que saem da frente", () => {
  it("voltam como estavam", () => {
    const aside = new PanelsAside();
    expect(aside.kept).toBeNull();
    aside.start("divided", OPEN);
    expect(aside.during("divided")).toBe(true);
    expect(aside.kept).toEqual(OPEN);
    expect(aside.end("divided")).toEqual(OPEN);
    expect(aside.during("divided")).toBe(false);
  });

  it("o que não começou não termina", () => {
    const aside = new PanelsAside();
    aside.start("divided", OPEN);
    expect(aside.end("immersive")).toBeNull();
    expect(aside.kept).toEqual(OPEN);
  });

  it("o que a pessoa abre ou fecha no meio fica assim", () => {
    const aside = new PanelsAside();
    aside.start("divided", { sidebarOpen: true, drawerOpen: false });
    aside.choose({ drawerOpen: true });
    aside.choose({ sidebarOpen: false });
    expect(aside.end("divided")).toEqual({ sidebarOpen: false, drawerOpen: true });
  });

  it("a tela cheia dentro da divisão devolve os painéis da divisão, e ela, os de antes", () => {
    const aside = new PanelsAside();
    aside.start("divided", OPEN);
    aside.start("immersive", CLOSED);
    expect(aside.kept).toEqual(OPEN);
    expect(aside.end("immersive")).toEqual(CLOSED);
    expect(aside.end("divided")).toEqual(OPEN);
  });

  it("a divisão que termina dentro da tela cheia deixa para ela os painéis de antes", () => {
    const aside = new PanelsAside();
    aside.start("divided", OPEN);
    aside.start("immersive", CLOSED);
    expect(aside.end("divided"), "na tela cheia eles seguem escondidos").toBeNull();
    expect(aside.end("immersive")).toEqual(OPEN);
  });

  it("a aba que toma o lugar de outra segue dela, sem mexer nela", () => {
    const old = new PanelsAside();
    old.start("divided", OPEN);
    const next = new PanelsAside();
    next.continueFrom(old);
    next.choose({ drawerOpen: false });
    expect(next.end("divided")).toEqual({ sidebarOpen: true, drawerOpen: false });
    expect(old.kept).toEqual(OPEN);
  });
});
