import type { Locator } from "@playwright/test";

import { attachment, expect, listing, test } from "./app";
import { textPdf } from "./pdf";

const attached = listing({
  attachments: [
    attachment(),
    attachment({ id: 2, name: "foto.png", kind: "image", imageType: "image/png" }),
    attachment({ id: 3, name: "jogo.exe", kind: "other", open: { verdict: "blocked" } }),
    attachment({
      id: 4,
      name: "fotos.zip",
      kind: "other",
      open: { verdict: "confirm", risk: "archive" },
    }),
  ],
  unreadable: [{ name: "fora.pdf", origin: { kind: "document" }, reason: "not_embedded" }],
  incomplete: true,
});

const documents = [{ name: "contrato.pdf", bytes: textPdf("Contrato", 5), listing: attached }];

/**
 * A razão de contraste entre o texto do elemento e o que está pintado atrás dele, somando os
 * fundos translúcidos dos ancestrais. De um degradê vale a pior parada.
 */
function contrast(target: Locator): Promise<number> {
  return target.evaluate((node) => {
    type Color = [number, number, number, number];
    const parse = (value: string): Color => {
      const parts = value.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0, 0];
      return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 1];
    };
    const over = (top: Color, below: Color): Color => {
      const mix = (index: 0 | 1 | 2): number => top[index] * top[3] + below[index] * (1 - top[3]);
      return [mix(0), mix(1), mix(2), 1];
    };
    const luminance = (color: Color): number => {
      const [red, green, blue] = color.slice(0, 3).map((channel) => {
        const value = channel / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * (red ?? 0) + 0.7152 * (green ?? 0) + 0.0722 * (blue ?? 0);
    };
    let layers: Color[][] = [];
    for (let at: Element | null = node; at; at = at.parentElement) {
      const style = getComputedStyle(at);
      const stops = style.backgroundImage.match(/rgba?\([^)]+\)/g)?.map(parse);
      layers = [...layers, stops ?? [parse(style.backgroundColor)]];
    }
    let grounds: Color[] = [[255, 255, 255, 1]];
    for (const layer of layers.reverse()) {
      grounds = layer.flatMap((color) => grounds.map((ground) => over(color, ground)));
    }
    const text = parse(getComputedStyle(node).color);
    return Math.min(
      ...grounds.map((ground) => {
        const [low = 0, high = 0] = [luminance(over(text, ground)), luminance(ground)].sort(
          (a, b) => a - b,
        );
        return (high + 0.05) / (low + 0.05);
      }),
    );
  });
}

for (const [name, theme] of [
  ["claro", "light"],
  ["escuro", "dark"],
] as const) {
  test(`no tema ${name}, avisos, erros e texto secundário se leem`, async ({ app }) => {
    const { page } = app;
    await app.launch({
      settings: { appearance: { theme } },
      documents: [
        ...documents,
        { name: "sigiloso.pdf", bytes: textPdf("Sigiloso", 1, { password: "segredo" }) },
      ],
      responses: { verify_attachment: { status: "checksum_matches" } },
      failures: { save_document_copy: "io" },
      waitForPage: false,
    });
    const readable = async (target: Locator, what: string): Promise<void> => {
      await expect(target).toBeVisible();
      expect(await contrast(target), what).toBeGreaterThanOrEqual(4.5);
    };

    await page.getByLabel("Senha do documento").fill("errada");
    await page.keyboard.press("Enter");
    await readable(page.locator(".field-error"), "senha incorreta");
    await readable(page.locator(".modal-subtitle"), "nome no diálogo");
    await readable(page.getByRole("button", { name: "Desbloquear" }).locator("span"), "botão");
    await page.keyboard.press("Escape");

    await expect(app.tab("contrato.pdf")).toHaveClass(/active/);
    await readable(page.locator(".page-total"), "total de páginas");
    await readable(page.locator(".attachments-button .badge"), "selo de anexos");
    await page.keyboard.press("Control+S");
    await readable(page.locator(".toast-error .toast-text"), "aviso de erro");
    await page.getByRole("button", { name: "Modo de página" }).click();
    await readable(page.locator(".menu-heading").first(), "título no menu");
    await readable(page.locator(".menu-shortcut").first(), "atalho no menu");
    await page.keyboard.press("Escape");

    await page.keyboard.press("Control+Shift+A");
    await readable(page.locator(".attachment-meta").first(), "metadados do anexo");
    await readable(page.locator(".unreadable .muted").first(), "arquivos de fora");
    await page.locator(".attachment-name").first().click();
    await readable(page.locator(".integrity.neutral span"), "conferência do anexo");
    await readable(page.locator(".properties dt").first(), "rótulo dos detalhes");
    await page.keyboard.press("Escape");
    await readable(page.locator(".drawer .attachment-note span"), "lista incompleta");
    await page.getByRole("button", { name: "jogo.exe", exact: true }).click();
    await readable(page.locator(".preview .attachment-note span"), "por que não abre");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "fotos.zip", exact: true }).click();
    await page.getByRole("button", { name: "Abrir com o aplicativo padrão" }).click();
    const question = page.getByRole("alertdialog");
    await readable(question.locator("dd").first(), "nome na pergunta");
    await readable(question.locator(".modal-text").first(), "motivo da pergunta");
  });
}

test("o foco do teclado se vê em cada parada da janela", async ({ app }) => {
  await app.launch({ documents });
  const { page } = app;
  await page.keyboard.press("Control+Shift+A");
  await page.locator(".tab.active").focus();
  for (let step = 0; step < 45; step += 1) {
    await page.keyboard.press("Tab");
    const seen = await page.evaluate(() => {
      const node = document.activeElement;
      if (!node || node === document.body) return { what: "nada", visible: true };
      // Estes campos mostram o foco na caixa em volta deles.
      const field = node.closest(".search-box, .zoom-box, .attachment-filter");
      const marks = [node, field].filter((one) => one !== null);
      const visible = marks.some((one) => {
        const { outlineStyle, outlineWidth, boxShadow } = getComputedStyle(one);
        return (outlineStyle !== "none" && outlineWidth !== "0px") || boxShadow !== "none";
      });
      const box = node.getBoundingClientRect();
      const what = `${node.className} ${node.getAttribute("aria-label") ?? node.textContent}`;
      return {
        what,
        visible: visible && box.width > 0 && Number(getComputedStyle(node).opacity) > 0,
      };
    });
    expect(seen.visible, seen.what).toBe(true);
  }
});

test("no alto contraste do Windows, o item em foco e o que está ligado se distinguem", async ({
  app,
}) => {
  await app.page.emulateMedia({ forcedColors: "active" });
  await app.launch({ documents });
  const { page } = app;
  const style = (target: Locator, property: "backgroundColor" | "outlineStyle") =>
    target.evaluate((node, name) => getComputedStyle(node)[name], property);
  const plain = await style(page.getByRole("button", { name: "Mais opções" }), "backgroundColor");
  expect(await style(page.locator(".tab.active"), "backgroundColor")).not.toBe(plain);
  expect(
    await style(page.getByRole("button", { name: "Painel lateral" }), "backgroundColor"),
  ).not.toBe(plain);
  const on = page.getByRole("button", { name: "Painel lateral" });
  const idle = await on.evaluate((node) => getComputedStyle(node).backgroundColor);
  await on.hover();
  await expect(on, "o mouse em cima não apaga o destaque").toHaveCSS("background-color", idle);
  await page.getByRole("button", { name: "Mais opções" }).press("Enter");
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowDown");
  expect(await style(page.locator(".menu-item:focus"), "outlineStyle")).toBe("solid");
});

test("com movimento reduzido, nada se move sozinho", async ({ app }) => {
  await app.page.emulateMedia({ reducedMotion: "reduce" });
  await app.launch({ documents });
  const { page } = app;
  await expect(page.locator(".attachments-button.has-attachments")).toBeVisible();
  const moving = () =>
    page.evaluate(() =>
      document
        .getAnimations()
        .filter((animation) => Number(animation.effect?.getComputedTiming().duration) > 0)
        .map((animation) => (animation as CSSAnimation).animationName),
    );
  expect(await moving()).toEqual([]);
  await page.keyboard.press("Control+W");
  await expect(page.locator(".hero-mark")).toBeVisible();
  expect(await moving()).toEqual([]);
});

test("com movimento reduzido, o que abre e fecha chega ao lugar de uma vez", async ({ app }) => {
  await app.page.emulateMedia({ reducedMotion: "reduce" });
  await app.launch({ documents });
  const { page } = app;
  // Todo movimento que começa, para não depender do instante em que se olha.
  await page.evaluate(() => {
    const moves: string[] = [];
    Object.assign(window, { moves });
    const note = (event: AnimationEvent | TransitionEvent): void => {
      const target = event.target as Element;
      for (const animation of target.getAnimations()) {
        if (Number(animation.effect?.getComputedTiming().duration) > 0) {
          moves.push(`${target.className}: ${event.type}`);
        }
      }
    };
    document.addEventListener("animationstart", note, true);
    document.addEventListener("transitionstart", note, true);
  });

  for (const name of ["Modo de página", "Aparência", "Mais opções"]) {
    await page.getByRole("button", { name }).click();
    await expect(page.getByRole("menu", { name })).toBeVisible();
    await page.keyboard.press("Escape");
  }
  await page.keyboard.press("Control+Shift+A");
  await expect(app.workspace.locator(".drawer")).toBeVisible();
  await page.keyboard.press("Control+Shift+A");
  await page.keyboard.press("F4");
  await page.keyboard.press("Control+e");
  await page.keyboard.press("Control+e");
  await page.keyboard.press("Control+d");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.mouse.move(700, 500);
  await page.keyboard.press("F11");
  await expect(page.locator(".topbar")).not.toBeInViewport();
  await page.mouse.move(700, 1);
  await expect(page.locator(".topbar")).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("F11");
  await page.keyboard.press("Control+l");
  await expect(page.locator(".shell")).toHaveClass(/presenting/);
  expect(await page.evaluate(() => (window as unknown as { moves: string[] }).moves)).toEqual([]);
});

test("o selo do tipo do anexo se lê, sem cobrir o nome nem a caixa de marcar", async ({ app }) => {
  const names = ["ata.pdf", "aula.pptx", "banco.sqlite", "sem-tipo"];
  const attachments = names.map((name, index) =>
    attachment({ id: index + 1, name, kind: name === "ata.pdf" ? "pdf" : "other" }),
  );
  const file = { name: "contrato.pdf", bytes: textPdf("Contrato", 1) };
  await app.launch({ documents: [{ ...file, listing: listing({ attachments }) }] });
  await app.page.keyboard.press("Control+Shift+a");
  const seals = app.workspace.locator(".attachment-ext");
  await expect(seals).toHaveCount(names.length);
  await expect(seals.first()).toHaveCSS("font-size", "11px");
  const covered = await seals.evaluateAll((nodes) =>
    nodes.map((seal) => {
      const { left, right, bottom } = seal.getBoundingClientRect();
      const row = seal.closest(".attachment");
      const box = (selector: string) => row?.querySelector(selector)?.getBoundingClientRect();
      const [check, text] = [box(".attachment-check input"), box(".attachment-text")];
      const low = row?.getBoundingClientRect().bottom ?? 0;
      return left < (check?.right ?? 0) || right > (text?.left ?? 0) || bottom > low;
    }),
  );
  expect(covered).toEqual(names.map(() => false));
});
