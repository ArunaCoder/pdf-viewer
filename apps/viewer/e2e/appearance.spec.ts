import type { Locator, Page } from "@playwright/test";

import { attachment, expect, test } from "./app";
import { textPdf } from "./pdf";

const listing = {
  attachments: [attachment(), attachment({ id: 2, name: "foto.png", kind: "image" })],
  unreadable: [
    { name: "fora.pdf", origin: { kind: "document" as const }, reason: "not_embedded" as const },
  ],
};

const documents = [{ name: "contrato.pdf", bytes: textPdf("Contrato", 5), listing }];

const useLightTheme = (page: Page) =>
  page.addInitScript(() => localStorage.setItem("violeta.theme", "light"));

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

for (const theme of ["claro", "escuro"]) {
  test(`no tema ${theme}, avisos, erros e texto secundário se leem`, async ({ app }) => {
    const { page } = app;
    if (theme === "claro") await useLightTheme(page);
    await app.launch({
      documents: [
        ...documents,
        { name: "sigiloso.pdf", bytes: textPdf("Sigiloso", 1, { password: "segredo" }) },
      ],
      responses: { verify_attachment: { status: "verified" } },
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
    await page.getByRole("button", { name: "Mais opções" }).click();
    await readable(page.locator(".menu-heading").first(), "título no menu");
    await readable(page.locator(".menu-shortcut").first(), "atalho no menu");
    await page.keyboard.press("Escape");

    await page.keyboard.press("Control+Shift+A");
    await readable(page.locator(".attachment-meta").first(), "metadados do anexo");
    await readable(page.locator(".unreadable .muted").first(), "arquivos de fora");
    await page.locator(".attachment-name").first().click();
    await readable(page.locator(".integrity.good span"), "anexo íntegro");
    await readable(page.locator(".properties dt").first(), "rótulo dos detalhes");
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
      const marks = [node, node.closest(".search-box")].filter((one) => one !== null);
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
