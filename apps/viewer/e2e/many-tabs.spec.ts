// A faixa com mais abas do que cabem, a lista de todas elas e a mudança de lugar.

import { attachment, expect, listing, test, type ViewerApp } from "./app";
import { textPdf } from "./pdf";

const bytes = textPdf("Documento", 2);
const letters = [..."abcdefghijklmnop"];
const names = letters.map((letter) => `${letter}.pdf`);

/** Abas da última vez, que esperam ser escolhidas para abrir: só a da frente é lida. */
async function openTabs(app: ViewerApp, tabs = names, front = tabs.at(-1) ?? ""): Promise<void> {
  await app.launch({
    documents: tabs.map((name) => ({ name, bytes, waiting: true })),
    front,
    waitForPage: true,
  });
}

const strip = (app: ViewerApp) => app.page.locator(".tabs");
const tabNames = (app: ViewerApp) => app.page.locator(".tab .tab-name");
const active = (app: ViewerApp) => app.page.locator(".tab.active .tab-name");
const listButton = (app: ViewerApp) => app.page.getByRole("button", { name: "Todas as abas" });

/** Se a aba está inteira dentro da faixa, fora das bordas esmaecidas. */
function isInSight(app: ViewerApp, name: string): Promise<boolean> {
  return app.tab(name).evaluate((tab) => {
    const own = tab.getBoundingClientRect();
    const strip = tab.parentElement as HTMLElement;
    const area = strip.getBoundingClientRect();
    const fade = (side: string) => (strip.classList.contains(side) ? 28 : 0);
    return (
      own.left >= area.left + fade("more-before") - 1 &&
      own.right <= area.right - fade("more-after") + 1
    );
  });
}

const lastOrder = async (app: ViewerApp) =>
  ((await app.calls("set_tabs")).at(-1)?.args.tabs as { order: number[] } | undefined)?.order;

/** Aperta o botão do mouse sobre a aba e o leva `distance` pixels para o lado. */
async function drag(app: ViewerApp, name: string, distance: number): Promise<void> {
  const box = await app.tab(name).boundingBox();
  if (!box) throw new Error(`tab ${name} has no box`);
  const [x, y] = [box.x + 30, box.y + box.height / 2];
  await app.page.mouse.move(x, y);
  await app.page.mouse.down();
  await app.page.mouse.move(x + distance / 2, y, { steps: 4 });
  await app.page.mouse.move(x + distance, y, { steps: 4 });
}

test("a aba ativa fica à vista, e a borda diz para que lado há mais", async ({ app }) => {
  await openTabs(app);
  await expect(strip(app)).toHaveClass(/more-before/);
  await expect(strip(app)).not.toHaveClass(/more-after/);
  expect(await isInSight(app, "p.pdf")).toBe(true);

  await app.page.keyboard.press("Control+Tab");
  await expect(active(app)).toHaveText("a.pdf");
  await expect(strip(app)).toHaveClass(/more-after/);
  await expect(strip(app)).not.toHaveClass(/more-before/);
  expect(await isInSight(app, "a.pdf")).toBe(true);

  for (let step = 0; step < 10; step += 1) await app.page.keyboard.press("Control+Tab");
  await expect(active(app)).toHaveText("k.pdf");
  expect(await isInSight(app, "k.pdf"), "no meio, fora das duas bordas").toBe(true);

  await app.page.setViewportSize({ width: 720, height: 480 });
  await expect.poll(() => isInSight(app, "k.pdf"), "a janela encolheu").toBe(true);
});

test("a roda do mouse rola a faixa de abas", async ({ app }) => {
  await openTabs(app);
  const left = () => strip(app).evaluate((node) => node.scrollLeft);
  const before = await left();
  expect(before).toBeGreaterThan(0);
  await strip(app).hover();
  await app.page.mouse.wheel(0, -300);
  await expect.poll(left).toBe(before - 300);
  await app.page.mouse.wheel(0, 300);
  await expect.poll(left).toBe(before);
});

test("fechar outra aba não puxa de volta a faixa que a pessoa rolou", async ({ app }) => {
  await openTabs(app);
  await strip(app).evaluate((node) => node.scrollTo(0, 0));
  await app.tab("b.pdf").click({ button: "middle" });
  await expect(tabNames(app)).toHaveCount(names.length - 1);
  expect(await strip(app).evaluate((node) => node.scrollLeft)).toBe(0);
});

test("a aba que chega em segundo plano não tira a ativa da vista", async ({ app }) => {
  await app.launch({
    documents: [
      { name: "a.pdf", bytes },
      ...names.slice(1).map((name) => ({ name, bytes, waiting: true })),
      { name: "novo.pdf", bytes, later: true },
    ],
    front: "a.pdf",
  });
  await app.deliver("novo.pdf", { background: true });
  await expect(tabNames(app)).toHaveCount(names.length + 1);
  await expect(active(app)).toHaveText("a.pdf");
  expect(await isInSight(app, "a.pdf")).toBe(true);
});

test("a lista de todas as abas só existe quando falta lugar, e leva a qualquer uma", async ({
  app,
}) => {
  await openTabs(app);
  await listButton(app).press("Enter");
  const items = app.page.getByRole("menuitemradio");
  await expect(items).toHaveCount(names.length);
  await expect(app.page.getByRole("menuitemradio", { name: "p.pdf" })).toBeChecked();
  await expect(app.page.getByRole("menuitemradio", { name: "p.pdf" })).toBeFocused();
  await app.page.keyboard.press("c");
  await app.page.keyboard.press("Enter");
  await expect(active(app)).toHaveText("c.pdf");
  expect(await isInSight(app, "c.pdf")).toBe(true);

  await app.tab("c.pdf").click({ button: "right" });
  await app.page.getByRole("menuitem", { name: "Fechar as outras" }).click();
  await expect(tabNames(app)).toHaveCount(1);
  await expect(listButton(app)).toBeHidden();
});

test("na lista, os nomes repetidos ganham a pasta, e o que falta salvar é dito", async ({
  app,
}) => {
  await app.page.setViewportSize({ width: 720, height: 480 });
  await app.launch({
    documents: [
      { name: "contrato.pdf", folder: "C:\\Processos\\12", bytes, waiting: true },
      { name: "contrato.pdf", folder: "C:\\Processos\\34", bytes, waiting: true },
      ...names.slice(0, 4).map((name) => ({ name, bytes })),
    ],
  });
  await listButton(app).click();
  await expect(app.page.getByRole("menuitemradio")).toHaveText([
    "contrato.pdf (12)",
    "contrato.pdf (34)",
    "a.pdf",
    "b.pdf",
    "c.pdf",
    "d.pdf",
  ]);
});

/** A aba e o que está escrito nela: onde o texto começa e acaba, e se passa do lugar dele. */
function readTab(app: ViewerApp, name: string) {
  return app.tab(name).evaluate((tab) => {
    const label = tab.querySelector(".tab-label") as HTMLElement;
    const range = document.createRange();
    range.selectNodeContents(label);
    const [text, own] = [range.getBoundingClientRect(), tab.getBoundingClientRect()];
    return {
      width: Math.round(own.width),
      text: label.textContent,
      from: text.left - own.left,
      to: text.right - own.left,
      cut: label.scrollWidth > label.clientWidth,
    };
  });
}

test.describe("com doze abas numa tela comum", () => {
  const similar = Array.from(
    { length: 12 },
    (_, index) => `Nota fiscal de serviço 2026-${String(index + 1).padStart(4, "0")}.pdf`,
  );
  const [first = "", second = ""] = similar;

  test.beforeEach(async ({ app }) => {
    await app.page.setViewportSize({ width: 1366, height: 768 });
  });

  test("o nome longo ainda diz qual é o documento", async ({ app }) => {
    await openTabs(app, similar, first);
    const [active, resting] = [await readTab(app, first), await readTab(app, second)];
    expect(resting.width).toBeGreaterThanOrEqual(165);
    expect(resting.text).toMatch(/^Nota fiscal.*…0002$/);
    expect(resting.cut).toBe(false);
    expect(active.text, "a da frente cede lugar ao botão de fechar").toMatch(/^Nota f.*…0001$/);
    expect(active.cut).toBe(false);
    expect(active.width).toBe(resting.width);
  });

  test("o nome não sai do lugar quando o mouse passa, nem a aba muda de largura", async ({
    app,
  }) => {
    await openTabs(app, similar, first);
    const close = app.tab(second).getByRole("button", { name: /^Fechar/, includeHidden: true });
    await expect(close).toBeHidden();
    const before = await readTab(app, second);
    await app.tab(second).hover();
    await expect(close).toBeVisible();
    expect(await readTab(app, second)).toEqual(before);
    await close.click();
    await expect(tabNames(app)).toHaveCount(similar.length - 1);
  });

  test("a janela que cresce devolve ao nome o que ela tinha tirado", async ({ app }) => {
    const name = "Contrato de locação 2026.pdf";
    await app.page.setViewportSize({ width: 720, height: 480 });
    await openTabs(app, [name, "a.pdf", "b.pdf", "c.pdf"], "a.pdf");
    expect((await readTab(app, name)).text).toMatch(/^Contrato.*…2026$/);
    await app.page.setViewportSize({ width: 1366, height: 768 });
    await expect
      .poll(async () => (await readTab(app, name)).text)
      .toMatch(/^Contrato de locação 2026/);
  });

  test("a aba que cresce quando os anexos chegam continua inteira à vista", async ({ app }) => {
    const name = "Contrato de locação do galpão 2026.pdf";
    await app.page.setViewportSize({ width: 720, height: 480 });
    await app.launch({
      documents: [
        ...similar.slice(0, 2).map((other) => ({ name: other, bytes, waiting: true })),
        { name, bytes, listing: listing({ attachments: [attachment()] }) },
      ],
    });
    await expect(app.tab(name).locator(".tab-dot")).toBeVisible();
    await expect.poll(() => isInSight(app, name)).toBe(true);
    await expect(app.tab(name)).toHaveAccessibleName(`${name}, 1 anexo`);
  });
});

test("Alt e um número vão à aba daquele lugar, e Alt+9, à última", async ({ app }) => {
  await openTabs(app);
  const { page } = app;
  await page.keyboard.press("Alt+2");
  await expect(active(app)).toHaveText("b.pdf");
  await page.keyboard.press("Alt+8");
  await expect(active(app)).toHaveText("h.pdf");
  await page.keyboard.press("Alt+9");
  await expect(active(app)).toHaveText("p.pdf");
});

test("Alt com o número de uma aba que não existe não muda nada", async ({ app }) => {
  await openTabs(app, ["a.pdf", "b.pdf"]);
  await app.page.keyboard.press("Alt+5");
  await expect(active(app)).toHaveText("b.pdf");
});

test.describe("mudar uma aba de lugar", () => {
  const few = ["a.pdf", "b.pdf", "c.pdf", "d.pdf"];

  test("pelo teclado, a ativa; na faixa, a que está com o foco, que não o perde", async ({
    app,
  }) => {
    await openTabs(app, few);
    const { page } = app;
    await page.keyboard.press("Control+Shift+PageUp");
    await expect(tabNames(app)).toHaveText(["a.pdf", "b.pdf", "d.pdf", "c.pdf"]);
    await expect(app.workspace.locator(".viewer-container")).toBeFocused();
    await page.keyboard.press("Control+Shift+PageDown");
    await page.keyboard.press("Control+Shift+PageDown");
    await expect(tabNames(app), "na ponta, fica").toHaveText(few);

    await app.tab("b.pdf").focus();
    await page.keyboard.press("Control+Shift+PageUp");
    await expect(tabNames(app)).toHaveText(["b.pdf", "a.pdf", "c.pdf", "d.pdf"]);
    await expect(app.tab("b.pdf")).toBeFocused();
    await page.keyboard.press("Control+Shift+PageDown");
    await expect(app.tab("b.pdf")).toBeFocused();
    await page.keyboard.press("Control+Shift+PageDown");
    await expect(tabNames(app)).toHaveText(["a.pdf", "c.pdf", "b.pdf", "d.pdf"]);
    await expect(app.tab("b.pdf")).toBeFocused();
    await expect(active(app), "o documento à vista é o mesmo").toHaveText("d.pdf");
    await expect.poll(() => lastOrder(app), "o Rust sabe da ordem").toEqual([1, 3, 2, 4]);
  });

  test("pelo menu da aba, que não oferece o que não há", async ({ app }) => {
    await openTabs(app, few);
    const left = app.page.getByRole("menuitem", { name: "Mover para a esquerda" });
    const right = app.page.getByRole("menuitem", { name: "Mover para a direita" });
    await app.tab("a.pdf").click({ button: "right" });
    await expect(left).toBeDisabled();
    await right.click();
    await expect(tabNames(app)).toHaveText(["b.pdf", "a.pdf", "c.pdf", "d.pdf"]);
    await app.tab("d.pdf").click({ button: "right" });
    await expect(right).toBeDisabled();
    await left.click();
    await expect(tabNames(app)).toHaveText(["b.pdf", "a.pdf", "d.pdf", "c.pdf"]);
  });

  test("com o mouse, e soltar não é um clique", async ({ app }) => {
    await openTabs(app, few);
    await drag(app, "a.pdf", 260);
    await expect(tabNames(app), "só muda ao soltar").toHaveText(few);
    await expect(app.tab("a.pdf")).toHaveClass(/dragging/);
    await app.page.mouse.up();
    await expect(tabNames(app)).toHaveText(["b.pdf", "c.pdf", "a.pdf", "d.pdf"]);
    await expect(active(app)).toHaveText("d.pdf");
    await expect.poll(() => lastOrder(app)).toEqual([2, 3, 1, 4]);
    const moved = await app.page
      .locator(".tab")
      .evaluateAll((tabs) => tabs.map((tab) => (tab as HTMLElement).style.translate));
    expect(moved, "nada ficou deslocado").toEqual(["", "", "", ""]);

    await app.tab("b.pdf").click();
    await expect(active(app), "o clique seguinte volta a valer").toHaveText("b.pdf");
  });

  test("o Esc desiste do arrasto", async ({ app }) => {
    await openTabs(app, few);
    await drag(app, "c.pdf", -300);
    await app.page.keyboard.press("Escape");
    await expect(app.tab("c.pdf")).not.toHaveClass(/dragging/);
    await app.page.mouse.up();
    await expect(tabNames(app)).toHaveText(few);
    await expect(active(app)).toHaveText("d.pdf");
  });

  test("levada até a borda, a aba faz a faixa rolar", async ({ app }) => {
    await openTabs(app);
    await strip(app).evaluate((node) => node.scrollTo(0, 0));
    await drag(app, "b.pdf", 2000);
    await expect
      .poll(() => strip(app).evaluate((node) => node.scrollLeft + node.clientWidth))
      .toBe(await strip(app).evaluate((node) => node.scrollWidth));
    await app.page.mouse.up();
    await expect(tabNames(app).last()).toHaveText("b.pdf");
    expect(await isInSight(app, "b.pdf")).toBe(true);
  });
});

test("fechar pelo teclado leva o foco à vizinha, para fechar várias seguidas", async ({ app }) => {
  await openTabs(app, ["a.pdf", "b.pdf", "c.pdf", "d.pdf", "e.pdf"]);
  await app.tab("b.pdf").focus();
  await app.page.keyboard.press("Delete");
  await expect(app.tab("c.pdf")).toBeFocused();
  await app.page.keyboard.press("Delete");
  await expect(app.tab("d.pdf")).toBeFocused();
  await expect(tabNames(app)).toHaveText(["a.pdf", "d.pdf", "e.pdf"]);
});
