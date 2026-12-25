import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  button,
  closeMenu,
  type MenuEntry,
  showMenu,
  showProgress,
  toast,
  withProgress,
} from "./ui";

// O happy-dom não tem a Popover API; a camada em que o aviso aparece é conferida no navegador.
HTMLElement.prototype.showPopover = () => undefined;

beforeEach(() => {
  closeMenu();
  for (const node of document.querySelectorAll(".toast")) node.remove();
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
    showMenu(anchor, entries, { x: 10, y: 10, name: "Opções da página" });
    showMenu(anchor, entries, { x: 40, y: 40, name: "Opções da página" });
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
    const at = { x: 10, y: 10, name: "Opções do campo" };
    showMenu(field, [{ label: "Colar", run: act }], at);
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
    expect(shown()).toHaveLength(3);
    expect(shown(), "o erro não é empurrado para fora pelos outros").toContain("Falhou.");
  });

  it("a pergunta espera a resposta: nem o tempo nem os outros avisos a tiram", () => {
    vi.useFakeTimers();
    toast("warning", "Reabrir as abas?", undefined, { refused: () => undefined });
    for (let index = 0; index < 9; index += 1) toast("info", `Aviso ${index}`);
    vi.advanceTimersByTime(60_000);
    expect(shown()).toEqual(["Reabrir as abas?"]);
    vi.useRealTimers();
  });

  it("o aviso longo fica mais tempo do que o curto", () => {
    vi.useFakeTimers();
    const path = `Cópia salva em C:\\Processos\\${"pasta\\".repeat(15)}contrato.pdf`;
    toast("success", path);
    toast("success", "Texto copiado.");
    vi.advanceTimersByTime(5900);
    expect(shown()).toEqual([path, "Texto copiado."]);
    vi.advanceTimersByTime(200);
    expect(shown()).toEqual([path]);
    vi.advanceTimersByTime(8000);
    expect(shown()).toEqual([]);
    vi.useRealTimers();
  });

  it("com a janela escondida, o tempo só começa a contar quando ela volta", () => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    toast("success", "Texto copiado.");
    vi.advanceTimersByTime(60_000);
    expect(shown()).toEqual(["Texto copiado."]);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(5900);
    expect(shown()).toEqual(["Texto copiado."]);
    vi.advanceTimersByTime(200);
    expect(shown()).toEqual([]);
    hidden.mockRestore();
    vi.useRealTimers();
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

  it("o trabalho que se pode interromper tem como", () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    const progress = showProgress("Calculando…", cancel);
    vi.advanceTimersByTime(1000);
    const node = document.querySelector<HTMLButtonElement>(".toast-progress button");
    expect(node?.textContent).toBe("Cancelar");
    node?.click();
    expect(cancel).toHaveBeenCalledOnce();
    progress.update("Cancelando…");
    expect(shown()).toEqual(["Cancelando…"]);
    progress.end();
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
