import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ViewState } from "./document-view";
import { Toolbar, type ToolbarActions, type ToolbarView } from "./toolbar";
import { closeMenu } from "./ui";

// O pdf.js só carrega num navegador de verdade; daqui a barra só quer os números dos modos.
vi.mock("./pdfjs", () => ({
  viewerLib: {
    ScrollMode: { VERTICAL: 0, HORIZONTAL: 1, WRAPPED: 2, PAGE: 3 },
    SpreadMode: { NONE: 0, ODD: 1, EVEN: 2 },
  },
}));

function viewWith(changes: Partial<ViewState> = {}) {
  const state: ViewState = {
    loaded: true,
    page: 4,
    pages: 30,
    scale: 1,
    scaleValue: "auto",
    rotation: 0,
    scrollMode: 0,
    spreadMode: 0,
    sidebarOpen: true,
    sidebarShown: true,
    drawerOpen: false,
    nightMode: false,
    attachmentCount: 0,
    attachmentsFailed: false,
    modified: false,
    canSave: false,
    signed: false,
    canGoBack: false,
    annotating: false,
    bookmarked: false,
    canGoForward: false,
    pageLabel: null,
    hasText: null,
    find: { query: "", status: "idle", current: 0, total: 0 },
    ...changes,
  };
  return {
    state,
    info: { id: 1, name: "livro.pdf", path: "C:\\livro.pdf", size: 10, parentId: null, view: null },
    findOptions: { caseSensitive: false, entireWord: false },
    clearFind: vi.fn(),
    find: vi.fn(),
    focus: vi.fn(),
    goBack: vi.fn(),
    toggleAnnotations: vi.fn(),
    toggleBookmark: vi.fn(),
    goForward: vi.fn(),
    goToLabel: vi.fn((text: string) => text === "iv"),
    nextPage: vi.fn(),
    previousPage: vi.fn(),
    properties: vi.fn(),
    rotate: vi.fn(),
    setDrawer: vi.fn(),
    setNightMode: vi.fn(),
    setScale: vi.fn(),
    setScrollMode: vi.fn(),
    setSidebar: vi.fn(),
    setSpreadMode: vi.fn(),
    showSignatures: vi.fn(),
    zoomIn: vi.fn(),
    zoomOut: vi.fn(),
  };
}

const ACTIONS: ToolbarActions = {
  open: vi.fn(),
  save: vi.fn(),
  saveCopy: vi.fn(),
  showInFolder: vi.fn(),
  print: vi.fn(),
  extractPages: vi.fn(),
  joinFiles: vi.fn(),
  toggleFullscreen: vi.fn(),
};

function mount(view: ToolbarView, actions: ToolbarActions = ACTIONS) {
  const toolbar = new Toolbar(actions);
  document.body.replaceChildren(toolbar.root);
  toolbar.bind(view);
  const find = <T extends HTMLElement>(selector: string): T => {
    const node = toolbar.root.querySelector<T>(selector);
    if (!node) throw new Error(`missing ${selector}`);
    return node;
  };
  return {
    toolbar,
    find,
    named: (name: string) => find<HTMLButtonElement>(`[aria-label="${name}"]`),
  };
}

function typePage(field: HTMLInputElement, text: string): void {
  field.focus();
  field.value = text;
  field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
}

beforeEach(() => {
  closeMenu();
  vi.clearAllMocks();
});

describe("campo de página", () => {
  it("mostra o número e o total", () => {
    const { find } = mount(viewWith());
    expect(find<HTMLInputElement>(".page-input").value).toBe("4");
    expect(find(".page-total").textContent).toBe("de 30");
  });

  it("com rótulo, mostra o rótulo e diz a posição no arquivo", () => {
    const { find } = mount(viewWith({ pageLabel: "iv" }));
    expect(find<HTMLInputElement>(".page-input").value).toBe("iv");
    expect(find(".page-total").textContent).toBe("(4 de 30)");
  });

  it("aceita o rótulo digitado e devolve o foco ao documento", () => {
    const view = viewWith({ pageLabel: "iii", page: 3 });
    const { find } = mount(view);
    typePage(find(".page-input"), " iv ");
    expect(view.goToLabel).toHaveBeenCalledWith("iv");
    expect(view.focus).toHaveBeenCalled();
  });

  it("recusa a página que não existe, e diz o que vale", () => {
    const view = viewWith();
    const { find } = mount(view);
    typePage(find(".page-input"), "99");
    expect(find(".page-input").getAttribute("aria-invalid")).toBe("true");
    expect(find(".page-field").textContent).toContain("Digite um número de 1 a 30.");
    expect(view.focus).not.toHaveBeenCalled();
  });
});

describe("voltar e avançar", () => {
  it("só ficam ativos quando há para onde ir", () => {
    const view = viewWith();
    const { toolbar, named } = mount(view);
    expect([named("Voltar").disabled, named("Avançar").disabled]).toEqual([true, true]);
    view.state.canGoBack = true;
    toolbar.render();
    expect([named("Voltar").disabled, named("Avançar").disabled]).toEqual([false, true]);
    named("Voltar").click();
    expect(view.goBack).toHaveBeenCalledOnce();
  });
});

describe("busca", () => {
  const status = (root: HTMLElement) => root.querySelector(".search-box [role=status]");

  it("num PDF sem texto, avisa já ao entrar no campo", () => {
    const { toolbar } = mount(viewWith({ hasText: false }));
    expect(status(toolbar.root)?.textContent).toBe("");
    toolbar.focusSearch();
    expect(status(toolbar.root)?.textContent).toBe(
      "Este PDF é uma imagem: não há texto para buscar.",
    );
  });

  it("enquanto não se sabe se há texto, não afirma que falta", () => {
    const { toolbar } = mount(viewWith({ hasText: null }));
    toolbar.focusSearch();
    expect(status(toolbar.root)?.textContent).toBe("");
  });
});

it("imprimir está na barra e no menu, e só age com o documento lido", () => {
  const { named, toolbar } = mount(viewWith());
  named("Imprimir").click();
  expect(ACTIONS.print).toHaveBeenCalledOnce();
  named("Mais opções").click();
  const labels = [...document.querySelectorAll(".menu .menu-label")].map(
    (node) => node.textContent,
  );
  expect(labels).toContain("Imprimir…");
  closeMenu();
  toolbar.bind(viewWith({ loaded: false }));
  expect(named("Imprimir").disabled).toBe(true);
});

describe("salvar", () => {
  const menuItem = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>(".menu .menu-item")].find(
      (item) => item.querySelector(".menu-label")?.textContent === label,
    );

  it("o botão só aparece com alteração por salvar, e devolve o foco ao sumir", () => {
    const view = viewWith();
    const { toolbar, named } = mount(view);
    expect(named("Salvar").hidden).toBe(true);
    view.state.modified = true;
    toolbar.render();
    expect(named("Salvar").hidden).toBe(false);
    expect(named("Salvar").title).toBe("Salvar (Ctrl+S)");
    named("Salvar").focus();
    named("Salvar").click();
    expect(ACTIONS.save).toHaveBeenCalledOnce();
    view.state.modified = false;
    toolbar.render();
    expect(named("Salvar").hidden).toBe(true);
    expect(view.focus).toHaveBeenCalledOnce();
  });

  it("a linha do menu continua valendo para o que só está numa cópia", () => {
    const view = viewWith();
    const { named } = mount(view);
    named("Mais opções").click();
    expect(menuItem("Salvar")?.disabled).toBe(true);
    closeMenu();
    view.state.canSave = true;
    named("Mais opções").click();
    expect(menuItem("Salvar")?.disabled).toBe(false);
  });
});

it("buscar o trecho escolhido na página é como digitá-lo", () => {
  const view = viewWith();
  const { toolbar, find } = mount(view);
  toolbar.search("limite");
  expect(find<HTMLInputElement>(".search-input").value).toBe("limite");
  expect(view.find).toHaveBeenCalledWith("limite", { again: false, previous: false });
});

it("cada aba mostra a busca dela", () => {
  const { toolbar, find } = mount(viewWith());
  const field = find<HTMLInputElement>(".search-input");
  toolbar.bind(viewWith({ find: { query: "limite ", status: "found", current: 1, total: 2 } }));
  expect([field.value, find(".search-count").textContent]).toEqual(["limite ", "1 de 2"]);
  toolbar.bind(viewWith());
  expect([field.value, find(".search-count").textContent]).toEqual(["", ""]);
});

it("enquanto o documento carrega, respondem só o menu e a busca, que espera por ele", () => {
  const { toolbar } = mount(viewWith({ loaded: false }));
  const enabled = [...toolbar.root.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
  expect(enabled.map((node) => node.getAttribute("aria-label"))).toEqual([
    "Ocorrência anterior",
    "Próxima ocorrência",
    "Opções de busca",
    "Mais opções",
  ]);
});
