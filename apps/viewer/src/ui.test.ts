import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  button,
  closeMenu,
  type MenuEntry,
  showMenu,
  toast,
  typeaheadIndex,
  withProgress,
} from "./ui";

// O happy-dom não tem a Popover API; a camada em que o aviso aparece é conferida no navegador.
HTMLElement.prototype.showPopover = () => undefined;

beforeEach(() => {
  closeMenu();
  for (const node of document.querySelectorAll(".toast")) node.remove();
});

describe("busca pela inicial no menu", () => {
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

describe("menu", () => {
  const opened = (entries: MenuEntry[]): string | null => {
    const anchor = document.createElement("button");
    document.body.replaceChildren(anchor);
    showMenu(anchor, entries);
    return document.activeElement?.querySelector(".menu-label")?.textContent ?? null;
  };
  const run = (): void => undefined;

  it("começa no primeiro item que se pode escolher", () => {
    expect(
      opened([
        { label: "Mostrar na pasta", disabled: true, run },
        { label: "Propriedades", run },
        { separator: true },
        { label: "Vertical", checked: true, run },
      ]),
    ).toBe("Propriedades");
  });

  it("aberto num ponto, não é de botão nenhum: abre de novo em vez de fechar", () => {
    const anchor = document.createElement("button");
    document.body.replaceChildren(anchor);
    const entries: MenuEntry[] = [{ label: "Copiar", run }];
    showMenu(anchor, entries, { x: 10, y: 10 });
    showMenu(anchor, entries, { x: 40, y: 40 });
    expect(document.querySelectorAll(".menu")).toHaveLength(1);
    anchor.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(document.querySelectorAll(".menu"), "o clique em quem tinha o foco fecha").toHaveLength(
      0,
    );
    expect(anchor.hasAttribute("aria-expanded")).toBe(false);
  });

  it("aberto num ponto, devolve o foco antes de o item agir", () => {
    const field = document.createElement("input");
    document.body.replaceChildren(field);
    let focused: Element | null = null;
    const act = (): void => {
      focused = document.activeElement;
    };
    showMenu(field, [{ label: "Colar", run: act }], { x: 10, y: 10 });
    document
      .querySelector(".menu-item")
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    expect(focused).toBe(field);
  });

  it("numa lista de opções, começa na que está valendo", () => {
    expect(
      opened([
        { label: "50%", checked: false, run },
        { label: "100%", checked: true, run },
      ]),
    ).toBe("100%");
  });
});

describe("avisos", () => {
  const shown = (): Array<string | null> =>
    [...document.querySelectorAll(".toast:not(.leaving) .toast-text")].map(
      (node) => node.textContent,
    );

  it("o de erro fica até ser fechado; os outros passam", () => {
    vi.useFakeTimers();
    toast("error", "Não foi possível salvar.");
    toast("success", "Cópia salva.");
    vi.advanceTimersByTime(60_000);
    expect(shown()).toEqual(["Não foi possível salvar."]);
    vi.useRealTimers();
  });

  it("a falha interrompe o leitor de tela, e o resto espera a vez", () => {
    toast("error", "Falhou.");
    toast("info", "Tem anexos.");
    const region = (text: string) =>
      [...document.querySelectorAll(".toast")]
        .find((node) => node.textContent?.includes(text))
        ?.closest("[role]")
        ?.getAttribute("role");
    expect([region("Falhou."), region("Tem anexos.")]).toEqual(["alert", "status"]);
  });

  it("o mesmo aviso repetido não se empilha, e a pilha tem limite", () => {
    toast("error", "Falhou.");
    toast("error", "Falhou.");
    expect(shown()).toEqual(["Falhou."]);
    for (let index = 0; index < 9; index += 1) toast("info", `Aviso ${index}`);
    expect(shown()).toHaveLength(4);
    expect(shown(), "o erro não é empurrado para fora pelos outros").toContain("Falhou.");
  });

  it("o trabalho rápido não pisca aviso; o demorado mostra que corre", async () => {
    vi.useFakeTimers();
    await withProgress("Salvando…", Promise.resolve());
    vi.advanceTimersByTime(1000);
    expect(shown()).toEqual([]);
    let finish = (): void => undefined;
    const work = withProgress(
      "Salvando…",
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    vi.advanceTimersByTime(1000);
    expect(shown()).toEqual(["Salvando…"]);
    finish();
    await work;
    expect(shown()).toEqual([]);
    vi.useRealTimers();
  });
});

it("o botão cuja ação demora não aceita um segundo clique enquanto ela corre", async () => {
  let finish = (): void => undefined;
  const onClick = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const node = button({ label: "Salvar", onClick });
  node.click();
  node.click();
  expect(onClick).toHaveBeenCalledOnce();
  expect(node.getAttribute("aria-busy")).toBe("true");
  finish();
  await vi.waitFor(() => expect(node.getAttribute("aria-busy")).not.toBe("true"));
  node.click();
  expect(onClick).toHaveBeenCalledTimes(2);
});
