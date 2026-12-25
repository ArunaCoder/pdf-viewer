// Rolar juntos os dois documentos da tela dividida: guardam a diferença que tinham, cada um para
// no seu fim, e nenhum treme.

import { expect, test, type ViewerApp } from "./app";
import { textPdf } from "./pdf";
import { beside, boxOf, divide, expectSides, reading, side } from "./split";
import { chooseView, chooseZoom, goToPage, pageField, readingPoint, settle } from "./view";

const documents = [
  { name: "longo.pdf", bytes: textPdf("Longo", 12) },
  { name: "curto.pdf", bytes: textPdf("Curto", 6) },
];

const toggle = (app: ViewerApp) => app.page.getByRole("button", { name: "Rolar juntos" });

/** Onde cada um está, em páginas contadas do começo. */
async function places(app: ViewerApp): Promise<{ short: number; long: number }> {
  const at = async (name: string): Promise<number> => {
    await settle(app, reading(app, name));
    const { page, down } = await readingPoint(app, reading(app, name));
    return page + down;
  };
  return { short: await at("curto.pdf"), long: await at("longo.pdf") };
}

/** Rola o documento `name` com a roda, sem clicar nele. */
async function wheel(app: ViewerApp, name: string, distance: number): Promise<void> {
  const { x, y } = await boxOf(reading(app, name));
  await app.page.mouse.move(x + 200, y + 200);
  await app.page.mouse.wheel(0, distance);
  await app.page.waitForTimeout(100);
}

/** Os dois na tela, com o longo duas páginas à frente do curto. */
async function start(app: ViewerApp): Promise<void> {
  await app.launch({ documents });
  await divide(app);
  await goToPage(app, 2);
  await app.tab("longo.pdf").click();
  await goToPage(app, 4);
  await app.tab("curto.pdf").click();
  await expectSides(app, "curto.pdf", "longo.pdf");
}

test("cada um rola por si até a pessoa ligar, e o botão diz como está", async ({ app }) => {
  await start(app);
  const before = await places(app);
  await expect(toggle(app)).toHaveAttribute("aria-pressed", "false");
  await wheel(app, "curto.pdf", 500);
  const alone = await places(app);
  expect(alone.short).toBeGreaterThan(before.short + 0.3);
  expect(alone.long).toBe(before.long);

  await toggle(app).click();
  await expect(toggle(app)).toHaveAttribute("aria-pressed", "true");
  expect(await places(app), "ligar não move nenhum dos dois").toEqual(alone);
  await expect(reading(app, "curto.pdf"), "o teclado continua no documento").toBeFocused();
  await wheel(app, "curto.pdf", 300);
  const together = await places(app);
  expect(together.long - alone.long).toBeCloseTo(together.short - alone.short, 2);

  await app.page.keyboard.press("Control+Shift+l");
  await expect(toggle(app)).toHaveAttribute("aria-pressed", "false");
  await wheel(app, "curto.pdf", -400);
  expect((await places(app)).long).toBe(together.long);
});

test("a diferença entre eles se mantém pela roda, pelas teclas e pelo campo de página", async ({
  app,
}) => {
  await start(app);
  await app.page.keyboard.press("Control+Shift+l");
  const gap = async () => {
    const { long, short } = await places(app);
    return long - short;
  };
  expect(await gap()).toBeCloseTo(2, 1);
  const wanted = await gap();
  await wheel(app, "curto.pdf", 430);
  expect(await gap()).toBeCloseTo(wanted, 2);
  // A roda no outro o leva, sem o pôr em uso, e o que está em uso vai atrás.
  const before = await places(app);
  await wheel(app, "longo.pdf", 600);
  expect((await places(app)).short).toBeGreaterThan(before.short + 0.3);
  expect(await gap()).toBeCloseTo(wanted, 2);
  await expectSides(app, "curto.pdf", "longo.pdf");

  await app.page.keyboard.press("PageDown");
  await app.page.waitForTimeout(400);
  expect(await gap()).toBeCloseTo(wanted, 2);
  await goToPage(app, 3);
  await expect(pageField(app)).toHaveValue("3");
  expect((await places(app)).long).toBeCloseTo(5, 1);
  expect(await gap()).toBeCloseTo(wanted, 2);
});

test("com zooms diferentes, cada página acompanha a outra na mesma altura", async ({ app }) => {
  await start(app);
  await chooseZoom(app, "150%");
  await toggle(app).click();
  const before = await places(app);
  for (const distance of [350, 700, -200]) {
    await wheel(app, "curto.pdf", distance);
    const now = await places(app);
    const drift = now.long - now.short - (before.long - before.short);
    // O vão entre as páginas não cresce com o zoom: vale um pouco mais na página menor.
    expect(Math.abs(drift)).toBeLessThan(0.012);
  }
});

test("o mais curto para no fim dele e retoma a diferença na volta", async ({ app }) => {
  await start(app);
  await app.tab("longo.pdf").click();
  await toggle(app).click();
  const before = await places(app);
  await app.page.keyboard.press("End");
  await expect(pageField(app)).toHaveValue("12");
  const end = await places(app);
  expect(end.long).toBeGreaterThan(11);
  const atEnd = await reading(app, "curto.pdf").evaluate(
    (node) => node.scrollHeight - node.clientHeight - node.scrollTop,
  );
  expect(atEnd, "parado no fim, sem espaço vazio").toBeLessThanOrEqual(1);
  await wheel(app, "longo.pdf", -300);
  expect((await places(app)).long).toBeLessThan(end.long);
  expect((await places(app)).short, "ainda além do fim dele, não se mexe").toBe(end.short);

  await goToPage(app, 5);
  const back = await places(app);
  expect(back.long - back.short).toBeCloseTo(before.long - before.short, 2);
});

test("a rolagem não volta de um para o outro, nem treme", async ({ app }) => {
  await start(app);
  await toggle(app).click();
  await app.page.evaluate(() => {
    const seen: Record<string, number[]> = {};
    Object.assign(window, { seen });
    for (const area of document.querySelectorAll<HTMLElement>(".viewer-container")) {
      const name = area.closest(".workspace")?.getAttribute("aria-label") ?? "";
      seen[name] = [];
      area.addEventListener("scroll", () => seen[name]?.push(area.scrollTop));
    }
  });
  const { x, y } = await boxOf(reading(app, "curto.pdf"));
  await app.page.mouse.move(x + 200, y + 200);
  for (let step = 0; step < 12; step += 1) {
    await app.page.mouse.wheel(0, 60);
    await app.page.waitForTimeout(30);
  }
  await places(app);
  await app.page.waitForTimeout(500);
  const seen = await app.page.evaluate(
    () => (window as unknown as { seen: Record<string, number[]> }).seen,
  );
  for (const [name, tops] of Object.entries(seen)) {
    expect(tops.length, `${name} rolou`).toBeGreaterThan(5);
    expect(tops, `${name} só andou para a frente`).toEqual([...tops].sort((a, b) => a - b));
  }
});

test("mudar o espaço de cada um não desfaz a diferença", async ({ app }) => {
  await start(app);
  await toggle(app).click();
  const before = await places(app);
  await app.page.getByRole("separator", { name: "Divisão entre os documentos" }).focus();
  await app.page.keyboard.press("End");
  await app.page.waitForTimeout(400);
  await wheel(app, "curto.pdf", 200);
  const after = await places(app);
  expect(after.long - after.short).toBeCloseTo(before.long - before.short, 1);
});

test("o que se acomoda à janela que cresceu não leva o outro consigo", async ({ app }) => {
  await app.page.setViewportSize({ width: 1360, height: 640 });
  await start(app);
  await toggle(app).click();
  await wheel(app, "curto.pdf", 9000);
  const before = await places(app);
  await app.page.setViewportSize({ width: 1360, height: 900 });
  await app.page.waitForTimeout(400);
  const after = await places(app);
  expect(after.short, "no fim, ele recua com a área que cresceu").toBeLessThan(before.short - 0.1);
  expect(after.long).toBe(before.long);
});

test("em uma página por vez, virar a de um vira a do outro", async ({ app }) => {
  await start(app);
  await chooseView(app, "Uma página por vez");
  await app.tab("longo.pdf").click();
  await chooseView(app, "Uma página por vez");
  await toggle(app).click();
  await expect(pageField(app)).toHaveValue("4");
  await app.page.keyboard.press("ArrowRight");
  await expect(pageField(app)).toHaveValue("5");
  await expect(side(app, "curto.pdf").getByText("Curto, página 3")).toBeVisible();
  await app.tab("curto.pdf").click();
  await expect(pageField(app)).toHaveValue("3");
});

test("trocar um dos dois desliga, e passar o uso não", async ({ app }) => {
  await app.launch({ documents: [{ name: "nota.pdf", bytes: textPdf("Nota", 5) }, ...documents] });
  await app.tab("longo.pdf").click({ button: "right" });
  await app.page.getByRole("menuitem", { name: "Abrir ao lado" }).click();
  await expect(beside(app).locator(".page canvas").first()).toBeVisible();
  await toggle(app).click();
  await app.tab("longo.pdf").click();
  await expectSides(app, "longo.pdf", "curto.pdf");
  await expect(toggle(app)).toHaveAttribute("aria-pressed", "true");
  await app.tab("nota.pdf").click();
  await expectSides(app, "nota.pdf", "curto.pdf");
  await expect(toggle(app)).toHaveAttribute("aria-pressed", "false");
});
