import type { Page } from "@playwright/test";

import { expect, test, type ViewerApp } from "./app";
import { buildPdf, textPdf } from "./pdf";
import { area, settle } from "./view";

const documents = [{ name: "relatorio.pdf", bytes: textPdf("Relatório", 12) }];

function scrollTop(app: ViewerApp): Promise<number> {
  return app.workspace.locator(".viewer-container").evaluate((node) => node.scrollTop);
}

/** Espera a tecla mover o documento para baixo. */
async function expectScrolls(app: ViewerApp, key: string): Promise<void> {
  const before = await scrollTop(app);
  await app.page.keyboard.press(key);
  await expect.poll(() => scrollTop(app), `${key} rola o documento`).toBeGreaterThan(before);
}

const menuFocus = (page: Page) => page.locator(".menu-item:focus .menu-label");

test("PageDown, espaço e setas rolam depois de um clique na barra", async ({ app }) => {
  await app.launch({ documents });
  const { page } = app;
  for (const key of ["PageDown", "Space", "ArrowDown"]) {
    await page.getByRole("button", { name: "Aumentar zoom" }).click();
    await expectScrolls(app, key);
  }
  await page.locator(".thumb").nth(2).click();
  await expectScrolls(app, "PageDown");
});

/**
 * Aperta `first` e, enquanto a rolagem dela termina, `second`. A página fica ocupada no meio, e a
 * animação, que não depende dela, acaba antes de a segunda tecla ser atendida. Com `zoom`, ele
 * muda no primeiro passo da rolagem. Devolve de onde a segunda tecla partiu.
 */
async function pressAtTheEnd(
  app: ViewerApp,
  [first, second]: [string, string],
  { zoom = false } = {},
): Promise<number> {
  await area(app).evaluate((container, zooming) => {
    const occupy = (): void => {
      console.debug("ocupada");
      const start = performance.now();
      while (performance.now() - start < 600);
    };
    const change = (): void => {
      container.addEventListener("scrollend", occupy, { once: true });
      document.querySelector<HTMLElement>('[aria-label^="Aumentar zoom"]')?.click();
      container.focus({ preventScroll: true });
    };
    container.addEventListener("scroll", zooming ? change : occupy, { once: true });
    const note = (event: KeyboardEvent): void => {
      container.dataset.from = `${event.code} ${container.scrollTop}`;
    };
    window.addEventListener("keydown", note, { capture: true });
  }, zoom);
  const occupied = app.page.waitForEvent("console", (message) => message.text() === "ocupada");
  await app.page.keyboard.press(first);
  await occupied;
  await app.page.keyboard.press(second);
  await expect(area(app)).toHaveAttribute("data-from", new RegExp(`^${second} `));
  return Number((await area(app).getAttribute("data-from"))?.split(" ")[1]);
}

const screenStep = (app: ViewerApp): Promise<number> =>
  area(app).evaluate((container) => container.clientHeight * 0.875);

test("a tecla que chega quando a rolagem da anterior está acabando não se perde", async ({
  app,
}) => {
  await app.launch({ documents });
  await area(app).focus();
  const top = await scrollTop(app);
  const steps = 2 * (await screenStep(app));
  await pressAtTheEnd(app, ["PageDown", "Space"]);
  await expect.poll(() => scrollTop(app)).toBeGreaterThan(top + steps - 3);
  await settle(app);
  await pressAtTheEnd(app, ["ArrowDown", "ArrowDown"]);
  await expect.poll(() => scrollTop(app)).toBeGreaterThan(top + steps + 80 - 3);
  await settle(app);
  expect(await scrollTop(app), "nem anda a mais").toBeLessThan(top + steps + 80 + 3);
});

test("nem a que chega depois de um zoom no meio da rolagem", async ({ app }) => {
  await app.launch({ documents });
  await area(app).focus();
  const from = await pressAtTheEnd(app, ["PageDown", "Space"], { zoom: true });
  const step = await screenStep(app);
  await expect.poll(() => scrollTop(app)).toBeGreaterThan(from + step - 3);
});

test("com o foco do teclado num botão, espaço é do botão e PageDown, do documento", async ({
  app,
}) => {
  await app.launch({ documents });
  const next = app.page.getByRole("button", { name: "Próxima página" });
  await next.focus();
  await app.page.keyboard.press("Space");
  await expect(app.page.locator(".page-input")).toHaveValue("2");
  await expect(next).toBeFocused();
  await expectScrolls(app, "PageDown");
});

test("a escolha num menu devolve o teclado a quem lê", async ({ app }) => {
  await app.launch({ documents });
  const { page } = app;
  const zoom = page.getByRole("button", { name: "Níveis de zoom" });
  await zoom.click();
  await page.getByRole("menuitemradio", { name: "150%" }).click();
  await expect(app.workspace.locator(".viewer-container")).toBeFocused();
  await expectScrolls(app, "PageDown");
  await zoom.press("Enter");
  await page.keyboard.press("Enter");
  await expect(zoom, "pelo teclado, o foco volta ao botão").toBeFocused();
  await expectScrolls(app, "PageDown");
});

test("em uma página por vez, as teclas de leitura viram a página", async ({ app }) => {
  await app.launch({ documents });
  const { page } = app;
  await page.keyboard.press("Control+0");
  await page.getByRole("button", { name: "Modo de página" }).click();
  await page.getByRole("menuitemradio", { name: "Uma página por vez" }).click();
  const current = page.locator(".page-input");
  await expect(current).toHaveValue("1");
  for (const [index, key] of ["PageDown", "Space", "ArrowDown", "ArrowRight"].entries()) {
    await page.keyboard.press(key);
    await expect(current, `${key} avança`).toHaveValue(String(index + 2));
  }
  for (const [index, key] of ["PageUp", "Shift+Space", "ArrowUp", "ArrowLeft"].entries()) {
    await page.keyboard.press(key);
    await expect(current, `${key} volta`).toHaveValue(String(4 - index));
  }
});

test("letra solta não é atalho dentro de um campo ou de uma lista do PDF", async ({ app }) => {
  const rect = { x: 60, y: 500, width: 160, height: 24 };
  await app.launch({
    documents: [
      {
        name: "formulario.pdf",
        bytes: buildPdf({
          pages: [
            {
              lines: ["Região"],
              fields: [
                { kind: "choice", name: "regiao", rect, options: ["Sul", "Norte"], value: "Sul" },
              ],
            },
            { lines: ["Fim"] },
          ],
        }),
      },
    ],
  });
  const list = app.workspace.locator("select");
  await list.focus();
  await app.page.keyboard.press("n");
  await expect(list).toHaveValue("Norte");
  await expect(app.page.locator(".page-input")).toHaveValue("1");
});

test.describe("atalhos", () => {
  test("Ctrl+G leva ao campo de página, que recusa o que não existe", async ({ app }) => {
    await app.launch({ documents });
    const { page } = app;
    await page.keyboard.press("Control+G");
    const field = page.getByLabel("Página atual");
    await expect(field).toBeFocused();
    await page.keyboard.type("abc");
    await page.keyboard.press("Enter");
    await expect(field).toHaveAttribute("aria-invalid", "true");
    await expect(page.locator(".page-field")).toContainText("Digite um número de 1 a 12.");
    await page.keyboard.type("7");
    await expect(field).toHaveAttribute("aria-invalid", "false");
    await page.keyboard.press("Enter");
    await expect(field).toHaveValue("7");
    await expect(app.workspace.locator(".viewer-container")).toBeFocused();
  });

  test("Ctrl+0, Ctrl+1 e Ctrl+2 ajustam o zoom, e não trocam de aba", async ({ app }) => {
    await app.launch({ documents: [...documents, { name: "b.pdf", bytes: textPdf("B", 3) }] });
    const { page } = app;
    const width = () =>
      app.workspace
        .locator(".page")
        .first()
        .evaluate((node) => node.clientWidth);
    const box = await app.workspace.locator(".viewer-container").boundingBox();
    await page.keyboard.press("Control+1");
    await expect.poll(width, "100%: 595 pontos a 96 por polegada").toBe(793);
    await page.keyboard.press("Control+2");
    await expect.poll(width).toBeGreaterThan((box?.width ?? 0) - 60);
    await page.keyboard.press("Control+0");
    const height = await app.workspace
      .locator(".page")
      .first()
      .evaluate((node) => node.clientHeight);
    expect(height, "a página inteira cabe na altura").toBeLessThanOrEqual(box?.height ?? 0);
    await expect(app.tab("b.pdf")).toHaveClass(/active/);
  });

  test("Ctrl+PageUp e Ctrl+PageDown trocam de aba, e Ctrl+F4 fecha", async ({ app }) => {
    await app.launch({ documents: [...documents, { name: "b.pdf", bytes: textPdf("B", 3) }] });
    const { page } = app;
    await expect(app.tab("b.pdf")).toHaveClass(/active/);
    await page.keyboard.press("Control+PageUp");
    await expect(app.tab("relatorio.pdf")).toHaveClass(/active/);
    await page.keyboard.press("Control+PageDown");
    await expect(app.tab("b.pdf")).toHaveClass(/active/);
    await page.keyboard.press("Control+F4");
    await expect(page.locator(".tab")).toHaveCount(1);
  });

  test("Ctrl+S e Ctrl+Shift+S salvam uma cópia", async ({ app }) => {
    await app.launch({ documents });
    await app.page.keyboard.press("Control+S");
    await app.page.keyboard.press("Control+Shift+S");
    await expect.poll(async () => (await app.calls("save_document_copy")).length).toBe(2);
  });

  test("o navegador não recebe recarregar, imprimir nem buscar", async ({ app }) => {
    await app.launch();
    await expect(app.page.locator(".welcome")).toBeVisible();
    const reached = await app.page.evaluate(() => {
      const press = (key: string, ctrlKey: boolean, shiftKey = false): boolean =>
        window.dispatchEvent(
          new KeyboardEvent("keydown", { key, ctrlKey, shiftKey, cancelable: true }),
        );
      return {
        F5: press("F5", false),
        "Ctrl+F5": press("F5", true),
        "Shift+F5": press("F5", false, true),
        "Ctrl+R": press("r", true),
        "Ctrl+P": press("p", true),
        "Ctrl+F": press("f", true),
        "Ctrl+G": press("g", true),
        "Ctrl+A": press("a", true),
        "Ctrl+C": press("c", true),
      };
    });
    expect(reached, "só o copiar segue adiante").toEqual({
      F5: false,
      "Ctrl+F5": false,
      "Shift+F5": false,
      "Ctrl+R": false,
      "Ctrl+P": false,
      "Ctrl+F": false,
      "Ctrl+G": false,
      "Ctrl+A": false,
      "Ctrl+C": true,
    });
  });

  test("o ponto de interrogação abre a lista de atalhos, e num campo é só o sinal", async ({
    app,
  }) => {
    const rect = { x: 60, y: 500, width: 200, height: 24 };
    const fields = [{ kind: "text" as const, name: "obs", rect }];
    const bytes = buildPdf({ pages: [{ lines: ["Obs."], fields }] });
    await app.launch({ documents: [{ name: "a.pdf", bytes }] });
    const { page } = app;
    const list = page.getByRole("dialog", { name: "Atalhos de teclado" });
    const field = app.workspace.locator(".annotationLayer input");
    await field.focus();
    await page.keyboard.press("Shift+?");
    await expect(field).toHaveValue("?");
    await page.keyboard.press("Control+f");
    await page.keyboard.press("Shift+?");
    await expect(page.getByRole("searchbox")).toHaveValue("?");
    await expect(list).toHaveCount(0);

    await area(app).focus();
    await page.keyboard.press("Shift+?");
    await expect(list).toBeVisible();
    await expect(list.locator(".shortcut", { hasText: "Atalhos de teclado" })).toContainText(
      "F1 ou ?",
    );
    await expect(list).toContainText("Espaço + arrastar");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+w");
    await page.getByRole("button", { name: "Não salvar" }).click();
    await expect(page.locator(".welcome")).toBeVisible();
    await page.keyboard.press("Shift+?");
    await expect(list, "também sem documento").toBeVisible();
  });

  test("F6 passa pelas áreas da janela", async ({ app }) => {
    await app.launch({ documents });
    const area = () =>
      app.page.evaluate(() =>
        [".tabs", ".toolbar", ".sidebar-root", ".viewer-container"].find((selector) =>
          document.activeElement?.closest(selector),
        ),
      );
    expect(await area()).toBe(".viewer-container");
    const seen: Array<string | undefined> = [];
    for (let step = 0; step < 4; step += 1) {
      await app.page.keyboard.press("F6");
      seen.push(await area());
    }
    expect(seen).toEqual([".tabs", ".toolbar", ".sidebar-root", ".viewer-container"]);
    await app.page.keyboard.press("Shift+F6");
    expect(await area()).toBe(".sidebar-root");
  });

  test("Alt+← volta de um link, e Alt+→ avança", async ({ app }) => {
    await app.launch({
      documents: [
        {
          name: "links.pdf",
          bytes: buildPdf({
            pages: [
              {
                lines: ["Sumário"],
                links: [{ rect: { x: 60, y: 600, width: 200, height: 30 }, page: 3 }],
              },
              { lines: ["Dois"] },
              { lines: ["Três"] },
            ],
          }),
        },
      ],
    });
    const back = app.page.getByRole("button", { name: "Voltar" });
    await expect(back).toBeDisabled();
    await app.workspace.locator(".linkAnnotation a").first().click();
    await expect(app.page.locator(".page-input")).toHaveValue("3");
    await app.page.keyboard.press("Alt+ArrowLeft");
    await expect(app.page.locator(".page-input")).toHaveValue("1");
    await app.page.keyboard.press("Alt+ArrowRight");
    await expect(app.page.locator(".page-input")).toHaveValue("3");
  });
});

test.describe("menus", () => {
  test("setas, Home, End, inicial e Esc andam no menu, e não no documento", async ({ app }) => {
    await app.launch({ documents });
    const { page } = app;
    const more = page.getByRole("button", { name: "Mais opções" });
    await more.press("Enter");
    const menu = page.getByRole("menu", { name: "Mais opções" });
    await expect(menu).toBeVisible();
    await expect(more).toHaveAttribute("aria-expanded", "true");
    await expect(menuFocus(page)).toHaveText("Abrir PDF…");
    await page.keyboard.press("ArrowDown");
    await expect(menuFocus(page)).toHaveText("Salvar cópia…");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowUp");
    await expect(menuFocus(page), "sobe do primeiro para o último").toHaveText("Propriedades");
    await page.keyboard.press("Home");
    await page.keyboard.press("End");
    await expect(menuFocus(page)).toHaveText("Propriedades");
    await page.keyboard.press("e");
    await expect(menuFocus(page)).toHaveText("Extrair páginas…");
    await page.keyboard.press("e");
    await expect(menuFocus(page)).toHaveText("Exportar texto…");
    await expect(page.locator(".page-input")).toHaveValue("1");
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(more).toBeFocused();
    await expect(more).toHaveAttribute("aria-expanded", "false");
  });

  test("a lista de opções abre na que está valendo e diz o que cada linha é", async ({ app }) => {
    await app.launch({ documents });
    const { page } = app;
    await page.keyboard.press("Control+2");
    await page.getByRole("button", { name: "Níveis de zoom" }).press("Enter");
    await expect(menuFocus(page)).toHaveText("Ajustar à largura");
    await page.keyboard.press("Tab");
    await expect(page.getByRole("menu"), "o Tab sai do menu e o fecha").toHaveCount(0);

    await page.getByRole("button", { name: "Modo de página" }).click();
    const group = page.getByRole("group", { name: "Rolagem" });
    await expect(group.getByRole("menuitemradio", { name: "Vertical" })).toBeChecked();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Aparência" }).click();
    await expect(page.getByRole("menuitemcheckbox", { name: "Leitura noturna" })).not.toBeChecked();
  });

  test("o segundo clique no botão fecha o menu dele", async ({ app }) => {
    await app.launch({ documents });
    const more = app.page.getByRole("button", { name: "Mais opções" });
    await more.click();
    await expect(app.page.getByRole("menu")).toBeVisible();
    await more.click();
    await expect(app.page.getByRole("menu")).toHaveCount(0);
  });
});
