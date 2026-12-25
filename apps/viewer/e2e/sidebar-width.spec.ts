import type { SettingsChange } from "../src/settings";
import type { ViewerApp } from "./app";
import { expect, test } from "./app";
import { textPdf } from "./pdf";
import { area, chooseZoom, expectFittedWidth } from "./view";

const DOCUMENT = { documents: [{ name: "contrato.pdf", bytes: textPdf("Contrato", 8) }] };

const handle = (app: ViewerApp) =>
  app.workspace.getByRole("separator", { name: "Largura do painel" });

/** A largura da barra e a da coluna dela, medidas no mesmo quadro. */
function widths(app: ViewerApp): Promise<{ bar: number; column: number }> {
  return app.workspace.evaluate((root) => {
    const width = (selector: string): number =>
      root.querySelector(selector)?.getBoundingClientRect().width ?? 0;
    return { bar: width(".sidebar-root"), column: width(".sidebar-slot") };
  });
}

/** As larguras que o Rust recebeu para guardar. */
async function saved(app: ViewerApp): Promise<unknown[]> {
  const calls = await app.calls("update_settings");
  return calls.map(({ args }) => (args.changes as SettingsChange).appearance?.sidebarWidth);
}

/** Puxa a borda da barra, sem soltar. */
async function pull(app: ViewerApp, distance: number): Promise<void> {
  const box = await handle(app).boundingBox();
  if (!box) throw new Error("a alça não está na tela");
  const x = box.x + box.width / 2;
  await app.page.mouse.move(x, 400);
  await app.page.mouse.down();
  await app.page.mouse.move(x + distance / 2, 400);
  await app.page.mouse.move(x + distance, 400);
}

test("arrastar a borda muda a largura junto com o gesto, dentro dos limites", async ({ app }) => {
  await app.launch(DOCUMENT);
  await area(app).focus();
  await pull(app, 80);
  expect(await widths(app), "a coluna acompanha sem deslizar").toEqual({ bar: 328, column: 328 });
  await app.page.mouse.up();
  await expect(area(app), "quem arrasta não sai da leitura").toBeFocused();
  await pull(app, 900);
  await app.page.mouse.up();
  expect((await widths(app)).bar).toBe(420);
  await pull(app, -900);
  await app.page.mouse.up();
  expect((await widths(app)).bar).toBe(200);
});

test("a largura guardada volta com o app, e a nova vale em todas as abas", async ({ app }) => {
  const documents = [...DOCUMENT.documents, { name: "b.pdf", bytes: textPdf("B", 3) }];
  await app.launch({ documents, settings: { appearance: { sidebarWidth: 300 } } });
  expect((await widths(app)).bar).toBe(300);
  await pull(app, 60);
  expect(await saved(app), "só se guarda a largura em que a pessoa soltou").toEqual([]);
  await app.page.mouse.up();
  await expect.poll(() => saved(app)).toEqual([360]);
  await app.tab("contrato.pdf").click();
  expect((await widths(app)).bar).toBe(360);
  await handle(app).dblclick();
  await expect.poll(async () => (await widths(app)).bar, "dois cliques, a original").toBe(248);
  await expect.poll(() => saved(app)).toEqual([360, 248]);
});

test("pelo teclado, as setas mudam a largura, e Home e End vão aos limites", async ({ app }) => {
  await app.launch(DOCUMENT);
  await chooseZoom(app, "Ajustar à largura");
  await handle(app).focus();
  await expect(handle(app)).toHaveAttribute("aria-valuenow", "248");
  await app.page.keyboard.press("ArrowRight");
  await expect(handle(app)).toHaveAttribute("aria-valuenow", "264");
  await app.page.keyboard.press("ArrowLeft");
  await app.page.keyboard.press("ArrowLeft");
  await expect(handle(app)).toHaveAttribute("aria-valuenow", "232");
  await app.page.keyboard.press("End");
  await expect(handle(app)).toHaveAttribute("aria-valuenow", "420");
  await expectFittedWidth(app);
  await app.page.keyboard.press("Home");
  await expect(handle(app)).toHaveAttribute("aria-valuenow", "200");
  await expect(handle(app)).toBeFocused();
});

test("na janela estreita, o documento fica com a maior parte", async ({ app }) => {
  await app.page.setViewportSize({ width: 720, height: 700 });
  await app.launch({ ...DOCUMENT, settings: { appearance: { sidebarWidth: 420 } } });
  await app.page.keyboard.press("F4");
  await expect.poll(async () => (await widths(app)).column).toBe(288);
  await handle(app).focus();
  await expect(handle(app)).toHaveAttribute("aria-valuemax", "288");
});

test("com a barra larga, as miniaturas ficam lado a lado e as setas seguem a grade", async ({
  app,
}) => {
  await app.launch(DOCUMENT);
  await handle(app).focus();
  await app.page.keyboard.press("End");
  const thumb = (page: number) => app.workspace.locator(`.thumb[data-page="${page}"]`);
  await thumb(1).focus();
  await app.page.keyboard.press("ArrowDown");
  await expect(thumb(3)).toBeFocused();
  await app.page.keyboard.press("ArrowRight");
  await expect(thumb(4)).toBeFocused();
  await app.page.keyboard.press("PageDown");
  await expect(thumb(8)).toBeFocused();
  await app.page.keyboard.press("Home");
  await expect(thumb(1)).toBeFocused();
});
