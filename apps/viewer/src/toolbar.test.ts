import { beforeEach, describe, expect, it, vi } from "vitest";

import type { FindState } from "./document-find";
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

// O happy-dom não tem a Popover API, que é onde o menu aparece.
HTMLElement.prototype.showPopover = () => undefined;

const NO_SEARCH: FindState = {
  query: "",
  status: "idle",
  current: 0,
  total: 0,
  searching: false,
};

function viewWith(changes: Partial<ViewState> = {}) {
  const state: ViewState = {
    loaded: true,
    page: 4,
    pages: 30,
    scale: 1,
    scaleValue: "1",
    fillsWidth: false,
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
    pointer: "select",
    annotating: false,
    bookmarked: false,
    canGoForward: false,
    pageLabel: null,
    hasText: null,
    sidebarSection: "pages",
    find: NO_SEARCH,
    ...changes,
  };
  return {
    state,
    info: { id: 1, name: "livro.pdf", path: "C:\\livro.pdf", size: 10, parentId: null, view: null },
    findOptions: {
      caseSensitive: false,
      matchDiacritics: false,
      entireWord: false,
      highlightAll: true,
    },
    clearFind: vi.fn(),
    copyRegion: vi.fn(),
    exportText: vi.fn(),
    find: vi.fn(),
    focus: vi.fn(),
    focusMatches: vi.fn(),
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
    setFindOption: vi.fn(),
    setScale: vi.fn(),
    setScrollMode: vi.fn(),
    setSidebar: vi.fn(),
    setSpreadMode: vi.fn(),
    showSignatures: vi.fn(),
    toggleMatches: vi.fn(),
    usePointer: vi.fn(),
    zoomIn: vi.fn(),
    zoomOut: vi.fn(),
    zoomToArea: vi.fn(),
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
  present: vi.fn(),
  splitEntries: () => [],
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

/** Digita `text` no campo e confirma. */
function submit(field: HTMLInputElement, text: string): void {
  field.focus();
  field.value = text;
  field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
}

/** O que o menu aberto oferece, na ordem. */
const menuLabels = () =>
  [...document.querySelectorAll(".menu .menu-label")].map((node) => node.textContent);

/** As linhas marcadas do menu aberto. */
const checkedLabels = () =>
  [...document.querySelectorAll('.menu [aria-checked="true"] .menu-label')].map(
    (node) => node.textContent,
  );

const menuItem = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>(".menu .menu-item")].find(
    (item) => item.querySelector(".menu-label")?.textContent === label,
  );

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
    submit(find(".page-input"), " iv ");
    expect(view.goToLabel).toHaveBeenCalledWith("iv");
    expect(view.focus).toHaveBeenCalled();
  });

  it("recusa a página que não existe, e diz o que vale", () => {
    const view = viewWith();
    const { find } = mount(view);
    submit(find(".page-input"), "99");
    expect(find(".page-input").getAttribute("aria-invalid")).toBe("true");
    expect(find(".page-field").textContent).toContain("Digite um número de 1 a 30.");
    expect(view.focus).not.toHaveBeenCalled();
  });
});

describe("zoom", () => {
  it("vale o número digitado, com ou sem o sinal de porcento", () => {
    const view = viewWith();
    const { find } = mount(view);
    expect(find<HTMLInputElement>(".zoom-input").value).toBe("100%");
    submit(find(".zoom-input"), "137%");
    expect(view.setScale).toHaveBeenLastCalledWith("1.37");
    submit(find(".zoom-input"), "80");
    expect(view.setScale).toHaveBeenLastCalledWith("0.8");
    expect(view.focus).toHaveBeenCalledTimes(2);
  });

  it("recusa o que não é um zoom, e diz o que vale", () => {
    const view = viewWith();
    const { find } = mount(view);
    submit(find(".zoom-input"), "9");
    expect(find(".zoom-input").getAttribute("aria-invalid")).toBe("true");
    expect(find(".zoom-field").textContent).toContain("Digite um zoom de 10% a 2500%.");
    expect(view.setScale).not.toHaveBeenCalled();
    find(".zoom-input").dispatchEvent(new Event("input"));
    expect(find(".zoom-field").textContent, "ao corrigir, o recado sai").toBe("");
  });

  it("confirmar o campo sem mexer nele não desfaz o ajuste à janela", () => {
    const view = viewWith({ scaleValue: "page-width", scale: 1.294 });
    const { find } = mount(view);
    submit(find(".zoom-input"), find<HTMLInputElement>(".zoom-input").value);
    expect(view.setScale).not.toHaveBeenCalled();
    expect(view.focus).toHaveBeenCalledOnce();
  });

  it("um botão só alterna a largura e a página inteira, e diz aonde leva", () => {
    const view = viewWith({ scaleValue: "page-width" });
    const { toolbar, named } = mount(view);
    named("Página inteira").click();
    expect(view.setScale).toHaveBeenLastCalledWith("page-fit");
    view.state.scaleValue = "page-fit";
    toolbar.render();
    expect(named("Ajustar à largura").title).toBe("Ajustar à largura (Ctrl+2)");
    named("Ajustar à largura").click();
    expect(view.setScale).toHaveBeenLastCalledWith("page-width");
  });

  it("com a página já na largura por outro zoom, o botão leva à página inteira", () => {
    const view = viewWith({ scaleValue: "auto", fillsWidth: true });
    mount(view).named("Página inteira").click();
    expect(view.setScale).toHaveBeenCalledWith("page-fit");
  });
});

describe("modo de página", () => {
  it("o menu marca a rolagem e as páginas lado a lado em uso", () => {
    const view = viewWith({ scrollMode: 2, spreadMode: 1 });
    const { named } = mount(view);
    named("Modo de página").click();
    expect(checkedLabels()).toEqual(["Várias por linha", "Em pares"]);
    menuItem("Uma página por vez")?.click();
    expect(view.setScrollMode).toHaveBeenCalledWith(3);
  });

  it("também gira e começa a apresentação", () => {
    const view = viewWith();
    const { named } = mount(view);
    named("Modo de página").click();
    menuItem("Girar à direita")?.click();
    expect(view.rotate).toHaveBeenCalledWith(90);
    named("Modo de página").click();
    menuItem("Apresentação")?.click();
    expect(ACTIONS.present).toHaveBeenCalledOnce();
  });
});

describe("ferramenta do mouse", () => {
  const TOOLS = ["Selecionar texto", "Mão", "Anotar"];

  it("uma por vez aparece ligada", () => {
    const view = viewWith();
    const { toolbar, named } = mount(view);
    const pressed = () => TOOLS.filter((name) => named(name).ariaPressed === "true");
    expect(pressed()).toEqual(["Selecionar texto"]);
    view.state.pointer = "hand";
    toolbar.render();
    expect(pressed()).toEqual(["Mão"]);
    view.state.annotating = true;
    toolbar.render();
    expect(pressed()).toEqual(["Anotar"]);
  });

  it("a mão, acionada de novo, volta a selecionar", () => {
    const view = viewWith();
    const { toolbar, named } = mount(view);
    named("Mão").click();
    expect(view.usePointer).toHaveBeenLastCalledWith("hand");
    view.state.pointer = "hand";
    toolbar.render();
    named("Mão").click();
    expect(view.usePointer).toHaveBeenLastCalledWith("select");
  });
});

it("o menu do documento traz a cópia de região e a exportação do texto", () => {
  const view = viewWith();
  const { named } = mount(view);
  named("Mais opções").click();
  expect(menuLabels()).toEqual(expect.arrayContaining(["Copiar região", "Exportar texto…"]));
  menuItem("Copiar região")?.click();
  expect(view.copyRegion).toHaveBeenCalledOnce();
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

  it("o leitor de tela ouve a posição, e só com a contagem fechada", () => {
    const find: FindState = {
      query: "limite",
      status: "found",
      current: 1,
      total: 7,
      searching: true,
    };
    const view = viewWith({ find });
    const { toolbar } = mount(view);
    const spoken = () => toolbar.root.querySelector(".visually-hidden")?.textContent;
    expect(spoken(), "a cada página procurada, a contagem ainda muda").toBe("");
    find.searching = false;
    toolbar.render();
    expect(spoken()).toBe("Ocorrência 1 de 7");
    find.current = 2;
    toolbar.render();
    expect(spoken()).toBe("Ocorrência 2 de 7");
  });

  it("as opções do pdf.js estão no menu, ligadas como a aba as tem", () => {
    const view = viewWith();
    const { named } = mount(view);
    named("Opções de busca").click();
    const items = [...document.querySelectorAll<HTMLButtonElement>(".menu .menu-item")];
    expect(
      items.map((item) => [
        item.querySelector(".menu-label")?.textContent,
        item.getAttribute("aria-checked"),
      ]),
    ).toEqual([
      ["Diferenciar maiúsculas", "false"],
      ["Diferenciar acentos", "false"],
      ["Palavras inteiras", "false"],
      ["Destacar todas", "true"],
    ]);
    items[1]?.click();
    expect(view.setFindOption).toHaveBeenCalledWith("matchDiacritics", true);
  });

  it("o botão da lista diz se ela está à vista", () => {
    const view = viewWith();
    const { toolbar, named } = mount(view);
    const list = named("Lista de ocorrências");
    list.click();
    expect(view.toggleMatches).toHaveBeenCalledOnce();
    expect(list.getAttribute("aria-pressed")).toBe("false");
    view.state.sidebarSection = "matches";
    toolbar.render();
    expect(list.getAttribute("aria-pressed")).toBe("true");
    view.state.sidebarShown = false;
    toolbar.render();
    expect(list.getAttribute("aria-pressed"), "com a barra fechada, não").toBe("false");
  });
});

it("imprimir está na barra e no menu, e só age com o documento lido", () => {
  const { named, toolbar } = mount(viewWith());
  named("Imprimir").click();
  expect(ACTIONS.print).toHaveBeenCalledOnce();
  named("Mais opções").click();
  expect(menuLabels()).toContain("Imprimir…");
  closeMenu();
  toolbar.bind(viewWith({ loaded: false }));
  expect(named("Imprimir").disabled).toBe(true);
});

describe("salvar", () => {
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
  const search: FindState = {
    ...NO_SEARCH,
    query: "limite ",
    status: "found",
    current: 1,
    total: 2,
  };
  toolbar.bind(viewWith({ find: search }));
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
