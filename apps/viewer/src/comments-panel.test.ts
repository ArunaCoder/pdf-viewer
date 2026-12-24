import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Comment } from "./comment-list";
import { CommentsPanel } from "./comments-panel";

const comment = (id: string, text: string): Comment => ({
  id,
  page: 1,
  kind: "note",
  author: "Ana",
  date: null,
  text,
  color: null,
  rect: [0, 0, 10, 10],
  quads: null,
  replies: [],
});

function mount() {
  const source = {
    list: vi.fn<() => Promise<Comment[]>>(async () => []),
    quoteOf: vi.fn(async () => ""),
  };
  const show = vi.fn();
  const panel = new CommentsPanel(source, { pageName: String, show });
  document.body.replaceChildren(panel.root);
  const texts = () =>
    [...panel.root.querySelectorAll(".comment-text")].map(({ textContent }) => textContent);
  const press = (label: string): void => {
    const buttons = [...panel.root.querySelectorAll("button")];
    buttons.find(({ textContent }) => textContent === label)?.click();
  };
  return { panel, source, show, texts, press };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const settle = () => vi.advanceTimersByTimeAsync(0);

describe("a leitura", () => {
  it("só começa quando a seção aparece, e diz que está lendo", async () => {
    const { panel, source } = mount();
    expect(source.list).not.toHaveBeenCalled();
    panel.setShown(true);
    expect(panel.root.textContent).toContain("Lendo os comentários…");
    await settle();
    expect(panel.root.textContent).toContain("Nenhum comentário neste documento.");
  });

  it("que falha é dita, e a nova tentativa traz a lista", async () => {
    const { panel, source, texts, press } = mount();
    source.list.mockRejectedValueOnce(new Error("worker gone"));
    panel.setShown(true);
    await settle();
    expect(panel.root.textContent).toContain("Não foi possível ler os comentários");
    source.list.mockResolvedValueOnce([comment("1R", "Conferir")]);
    [...panel.root.querySelectorAll("button")].at(-1)?.focus();
    press("Tentar de novo");
    expect(panel.root.textContent).toContain("Lendo os comentários…");
    expect(document.activeElement, "o foco não se perde com o botão").toBe(panel.root);
    await settle();
    expect(texts()).toEqual(["Conferir"]);
    expect(panel.root.textContent).not.toContain("Não foi possível ler");
  });

  it("que chega atrasada não passa por cima da mais nova", async () => {
    const { panel, source, texts } = mount();
    let finishFirst: (list: Comment[]) => void = () => undefined;
    source.list.mockReturnValueOnce(
      new Promise((resolve) => {
        finishFirst = resolve;
      }),
    );
    source.list.mockResolvedValueOnce([comment("1R", "depois")]);
    panel.setShown(true);
    panel.changed();
    await vi.runAllTimersAsync();
    expect(texts()).toEqual(["depois"]);
    finishFirst([comment("1R", "antes")]);
    await settle();
    expect(texts()).toEqual(["depois"]);
  });
});

describe("as mudanças", () => {
  it("seguidas viram uma leitura só, e com a seção fechada nenhuma", async () => {
    const { panel, source } = mount();
    panel.setShown(true);
    await settle();
    for (let change = 0; change < 5; change += 1) panel.changed();
    await vi.runAllTimersAsync();
    expect(source.list).toHaveBeenCalledTimes(2);
    panel.setShown(false);
    panel.changed();
    await vi.runAllTimersAsync();
    expect(source.list).toHaveBeenCalledTimes(2);
    panel.setShown(true);
    await settle();
    expect(source.list, "ao voltar, a lista se atualiza").toHaveBeenCalledTimes(3);
  });

  it("não refazem as linhas que ficaram iguais, e a que se moveu vai ao lugar novo", async () => {
    const { panel, source, show } = mount();
    const [first, second] = [comment("1R", "um"), comment("2R", "dois")];
    source.list.mockResolvedValueOnce([first, second]);
    panel.setShown(true);
    await settle();
    const before = panel.root.querySelectorAll(".comment-row");
    const moved: Comment = { ...second, rect: [50, 50, 60, 60] };
    source.list.mockResolvedValueOnce([{ ...first, text: "um, revisto" }, moved]);
    panel.changed();
    await vi.runAllTimersAsync();
    const after = panel.root.querySelectorAll<HTMLElement>(".comment-row");
    expect(after[0]).not.toBe(before[0]);
    expect(after[1]).toBe(before[1]);
    after[1]?.click();
    expect(show).toHaveBeenCalledWith(moved);
  });
});
