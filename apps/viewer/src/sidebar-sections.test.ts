import { beforeEach, describe, expect, it, vi } from "vitest";

import { el } from "./dom";
import { type SidebarSection, SidebarSections } from "./sidebar-sections";

function section(id: string, label: string) {
  const content = { setShown: vi.fn(), destroy: vi.fn() };
  const create = vi.fn((panel: HTMLElement) => {
    panel.append(el("button", { text: `conteúdo de ${label}` }));
    return content;
  });
  return { content, id, label, icon: "list", create } satisfies SidebarSection & {
    content: unknown;
  };
}

function mount() {
  const sections = new SidebarSections();
  const pages = section("pages", "Páginas");
  const notes = section("notes", "Comentários");
  const marks = section("marks", "Marcadores");
  sections.add(pages);
  sections.add(notes, { visible: false });
  sections.add(marks);
  document.body.replaceChildren(sections.strip, sections.panels);
  const tab = (label: string): HTMLButtonElement => {
    const node = sections.strip.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
    if (!node) throw new Error(`missing ${label}`);
    return node;
  };
  const press = (key: string) =>
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  return { sections, pages, notes, marks, tab, press };
}

beforeEach(() => vi.clearAllMocks());

describe("conteúdo sob demanda", () => {
  it("só monta a seção quando ela aparece, e uma vez", () => {
    const { sections, pages, marks } = mount();
    expect(pages.create, "a barra ainda está fechada").not.toHaveBeenCalled();
    sections.setOpen(true);
    expect(pages.create).toHaveBeenCalledOnce();
    expect(marks.create).not.toHaveBeenCalled();
    sections.show("marks");
    sections.show("pages");
    sections.show("marks");
    expect(marks.create).toHaveBeenCalledOnce();
  });

  it("diz ao conteúdo quando ele aparece e some, pela seção ou pela barra", () => {
    const { sections, pages } = mount();
    const shown = () => pages.content.setShown.mock.calls.map(([value]) => value);
    sections.setOpen(true);
    sections.show("marks");
    sections.show("pages");
    sections.setOpen(false);
    expect(shown()).toEqual([true, false, true, false]);
  });

  it("ao acabar, só desfaz o que foi montado", () => {
    const { sections, pages, marks } = mount();
    sections.setOpen(true);
    sections.destroy();
    expect(pages.content.destroy).toHaveBeenCalledOnce();
    expect(marks.content.destroy).not.toHaveBeenCalled();
  });
});

describe("faixa", () => {
  it("liga cada aba ao painel dela, com uma parada de Tab só", () => {
    const { sections, tab } = mount();
    sections.show("marks");
    const panel = document.getElementById(tab("Marcadores").getAttribute("aria-controls") ?? "");
    expect(panel?.hidden).toBe(false);
    expect(panel?.getAttribute("aria-labelledby")).toBe(tab("Marcadores").id);
    expect([tab("Páginas").tabIndex, tab("Marcadores").tabIndex]).toEqual([-1, 0]);
    expect(tab("Páginas").getAttribute("aria-selected")).toBe("false");
  });

  it("as setas trocam de seção, dão a volta e pulam a que está fora da faixa", () => {
    const { sections, tab, press } = mount();
    sections.setOpen(true);
    tab("Páginas").focus();
    press("ArrowRight");
    expect([sections.current, document.activeElement]).toEqual(["marks", tab("Marcadores")]);
    press("ArrowRight");
    expect(sections.current).toBe("pages");
    press("End");
    expect(sections.current).toBe("marks");
    press("Home");
    expect(sections.current).toBe("pages");
  });

  it("a seção que sai da faixa cede o lugar à primeira, sem perder o foco", () => {
    const { sections, tab } = mount();
    sections.setVisible("notes", true);
    sections.setOpen(true);
    sections.show("notes");
    sections.panels.querySelector<HTMLElement>(":scope > :not([hidden]) button")?.focus();
    sections.setVisible("notes", false);
    expect([sections.current, tab("Comentários").hidden]).toEqual(["pages", true]);
    expect(document.activeElement).toBe(tab("Páginas"));
    sections.show("notes");
    expect(sections.current, "fora da faixa, ela não abre").toBe("pages");
  });

  it("com mais de duas seções, só a que está à vista mostra o nome", () => {
    const { sections } = mount();
    expect(sections.strip.classList.contains("compact")).toBe(false);
    sections.setVisible("notes", true);
    expect(sections.strip.classList.contains("compact")).toBe(true);
  });
});
