import { attachment, expect, listing, test, type ViewerApp } from "./app";
import { buildPdf, textPdf } from "./pdf";
import { area, chooseAppearance, expectFittedWidth, pageWidth, settle } from "./view";

const attached = listing({
  attachments: Array.from({ length: 12 }, (_, index) =>
    attachment({ id: index + 1, name: `nota-${index + 1}.xml` }),
  ),
});

const documents = [{ name: "relatorio.pdf", bytes: textPdf("Relatório", 1200), listing: attached }];

/** Os controles da barra que passam da borda da janela. */
function outside(app: ViewerApp): Promise<string[]> {
  return app.page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(".toolbar button, .toolbar input")]
      .filter((node) => node.checkVisibility())
      .filter((node) => {
        const { left, right } = node.getBoundingClientRect();
        return left < 0 || right > window.innerWidth;
      })
      .map((node) => node.getAttribute("aria-label") ?? ""),
  );
}

test("em toda largura, da mínima à cheia, a barra cabe e os anexos ficam à mão", async ({
  app,
}) => {
  await app.launch({ documents });
  const { page } = app;
  await page.keyboard.press("End");
  await expect(page.locator(".page-input")).toHaveValue("1200");
  for (const width of [720, 800, 860, 960, 1024, 1100, 1280, 1600, 1920, 720]) {
    await page.setViewportSize({ width, height: 600 });
    await expect.poll(() => outside(app), `fora da janela em ${width} px`).toEqual([]);
    await expect(page.locator(".attachments-button")).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("button", { name: "Mais opções" })).toBeInViewport({ ratio: 1 });
  }
});

/** O que a pessoa consegue acionar: o nome de cada botão à vista e o de cada linha dos menus. */
async function reachable(app: ViewerApp): Promise<string[]> {
  const { page } = app;
  const buttons = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(".toolbar button")]
      .filter((node) => node.checkVisibility())
      .map((node) => node.getAttribute("aria-label") ?? ""),
  );
  const names = [...buttons];
  for (const menu of ["Níveis de zoom", "Mais opções"]) {
    await page.getByRole("button", { name: menu }).click();
    names.push(...(await page.getByRole("menu").locator(".menu-label").allTextContents()));
    await page.keyboard.press("Escape");
  }
  return names.map((name) => name.replace(/…$/, "").replace(/:.*$/, ""));
}

test("nenhum comando da barra deixa de existir quando a janela estreita", async ({ app }) => {
  await app.launch({ documents });
  const { page } = app;
  await page.setViewportSize({ width: 1920, height: 900 });
  const all = new Set(await reachable(app));
  expect([...all]).toEqual(
    expect.arrayContaining(["Mão", "Selecionar texto", "Imprimir", "Ajustar à largura"]),
  );
  for (const width of [1366, 1024, 860, 720]) {
    await page.setViewportSize({ width, height: 600 });
    await expect.poll(() => outside(app)).toEqual([]);
    const now = new Set(await reachable(app));
    // O campo que não coube vira um botão, e os três que moram nele voltam com o campo.
    const inSearch = ["Próxima ocorrência", "Ocorrência anterior", "Lista de ocorrências"];
    const lost = [...all].filter((name) => !now.has(name) && !inSearch.includes(name));
    expect(
      lost.filter((name) => name !== "Opções de busca"),
      `sumiram em ${width} px`,
    ).toEqual([]);
  }
});

test("o que não cabe na barra passa para o menu, e volta com a janela", async ({ app }) => {
  await app.launch({ documents });
  const { page } = app;
  const hand = page.getByRole("button", { name: "Mão" });
  const print = page.getByRole("button", { name: "Imprimir", exact: true });
  await expect(hand).toBeVisible();
  await expect(print).toBeVisible();
  await page.setViewportSize({ width: 720, height: 600 });
  await expect(hand).toBeHidden();
  await expect(print).toBeHidden();
  await page.getByRole("button", { name: "Mais opções" }).click();
  await expect(page.getByRole("menuitem", { name: "Imprimir…" }), "uma linha só").toHaveCount(1);
  await page.getByRole("menuitemradio", { name: "Mão" }).click();
  await expect(area(app)).toHaveClass(/hand/);
  await expect(hand, "ligada, ela fica à vista").toBeVisible();
  await page.setViewportSize({ width: 1360, height: 900 });
  await expect(hand).toHaveAttribute("aria-pressed", "true");
  await expect(print).toBeVisible();
  await page.getByRole("button", { name: "Mais opções" }).click();
  await expect(page.getByRole("menuitemradio", { name: "Mão" })).toHaveCount(0);
});

test("o zoom digitado vale, e o que não é zoom diz por quê", async ({ app }) => {
  await app.launch({ documents });
  const { page } = app;
  const field = page.getByRole("textbox", { name: "Zoom" });
  await field.fill("150%");
  await field.press("Enter");
  await expect.poll(() => pageWidth(app), "595 pontos a 96 por polegada, vezes 1,5").toBe(1190);
  await expect(area(app), "o foco volta ao documento").toBeFocused();
  await expect(field).toHaveValue("150%");
  await field.fill("muito");
  await field.press("Enter");
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator(".zoom-field").getByRole("status")).not.toHaveText("");
  await field.press("Escape");
  await expect(field, "desistir mostra o zoom em uso").toHaveValue("150%");
});

test("um botão só leva à largura e à página inteira, e o ajuste acompanha a janela", async ({
  app,
}) => {
  await app.launch({ documents });
  const { page } = app;
  await page.keyboard.press("Control+1");
  await page.getByRole("button", { name: "Ajustar à largura" }).click();
  await expectFittedWidth(app);
  await page.setViewportSize({ width: 1100, height: 800 });
  await expectFittedWidth(app);
  await page.getByRole("button", { name: "Página inteira" }).click();
  const fits = (): Promise<boolean> =>
    area(app).evaluate(
      (node) => (node.querySelector(".page")?.clientHeight ?? 0) <= node.clientHeight,
    );
  await expect.poll(fits).toBe(true);
  await expect(page.getByRole("button", { name: "Ajustar à largura" })).toBeVisible();
});

test("o menu Aparência muda o tema e a leitura noturna da aba", async ({ app }) => {
  await app.launch({ documents });
  await chooseAppearance(app, "Claro");
  await expect(app.page.locator("html")).toHaveAttribute("data-theme", "light");
  await chooseAppearance(app, "Leitura noturna");
  await expect(app.workspace).toHaveClass(/night/);
  await app.page.keyboard.press("Control+W");
  await expect(app.page.locator(".welcome")).toBeVisible();
  await app.page.getByRole("button", { name: "Aparência" }).click();
  await expect(
    app.page.getByRole("menuitemcheckbox", { name: "Leitura noturna" }),
    "sem documento, não há página que escurecer",
  ).toBeDisabled();
});

test("na janela mínima, o menu cabe na altura e rola até o último item", async ({ app }) => {
  await app.launch({ documents });
  const { page } = app;
  await page.setViewportSize({ width: 720, height: 480 });
  await page.getByRole("button", { name: "Mais opções" }).click();
  const box = await page.getByRole("menu").boundingBox();
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(480);
  await page.keyboard.press("End");
  await expect(page.getByRole("menuitem", { name: "Propriedades" })).toBeInViewport({ ratio: 1 });
});

test("sem lugar na barra, a busca abre abaixo dela e fecha com Esc", async ({ app }) => {
  await app.launch({ documents: [{ name: "a.pdf", bytes: textPdf("Relatório", 4) }] });
  const { page } = app;
  await page.setViewportSize({ width: 720, height: 600 });
  const field = page.getByLabel("Buscar no documento", { exact: true }).and(page.locator("input"));
  await expect(field).toBeHidden();
  await page.keyboard.press("Control+F");
  await expect(field).toBeFocused();
  const box = await field.boundingBox();
  expect(box?.width, "há espaço para ler o que se digita").toBeGreaterThan(150);
  await field.fill("Relatório");
  await expect(page.locator(".search-count")).toHaveText("1 de 4");
  await page.keyboard.press("Escape");
  await expect(field).toBeHidden();
  await expect(app.workspace.locator(".viewer-container :focus")).toHaveCount(1);
  await page.locator(".search-toggle").click();
  await expect(field).toBeFocused();
});

test("busca sem resultado é dita por extenso, e a de cada aba volta com ela", async ({ app }) => {
  await app.launch({
    documents: [
      { name: "a.pdf", bytes: textPdf("Relatório", 2) },
      { name: "b.pdf", bytes: textPdf("Parecer", 2) },
    ],
  });
  const { page } = app;
  const field = page.locator(".search-input");
  await field.fill("inexistente");
  await expect(page.locator(".search-box").getByRole("status")).toHaveText("Nenhuma ocorrência.");
  await app.tab("a.pdf").click();
  await expect(field).toHaveValue("");
  await expect(page.locator(".search-box").getByRole("status")).toHaveText("");
  await app.tab("b.pdf").click();
  await expect(field).toHaveValue("inexistente");
});

test("cada controle diz o próprio nome, valor e estado", async ({ app }) => {
  await app.launch({ documents });
  const { page } = app;
  await page.keyboard.press("Control+1");
  await expect(page.getByRole("textbox", { name: "Zoom" })).toHaveValue("100%");
  await expect(page.getByLabel("Página atual")).toHaveAccessibleDescription("de 1200");
  const attachments = page.getByRole("button", { name: "Anexos do documento: 12" });
  await expect(attachments).toHaveAttribute("aria-expanded", "false");
  await expect(attachments).toHaveAttribute("title", "Anexos do documento (Ctrl+Shift+A)");
  await attachments.click();
  await expect(attachments).toHaveAttribute("aria-expanded", "true");
});

test("com rótulos de página, o campo mostra o rótulo e aceita digitá-lo", async ({ app }) => {
  await app.launch({
    documents: [
      {
        name: "livro.pdf",
        bytes: textPdf("Livro", 30, { pageLabels: "<< /Nums [0 << /S /r >> 6 << /S /D >>] >>" }),
      },
    ],
  });
  const { page } = app;
  await page.keyboard.press("Control+G");
  await page.keyboard.type("iv");
  await page.keyboard.press("Enter");
  await expect(page.locator(".page-input")).toHaveValue("iv");
  await expect(page.locator(".page-total")).toHaveText("(4 de 30)");
});

test("num PDF sem texto, a busca avisa que não há o que buscar", async ({ app }) => {
  await app.launch({ documents: [{ name: "digitalizado.pdf", bytes: buildPdf({ pages: [{}] }) }] });
  await app.page.keyboard.press("Control+F");
  await expect(app.page.locator(".search-box").getByRole("status")).toHaveText(
    "Este PDF é uma imagem: não há texto para buscar.",
  );
});

test("a abertura demorada mostra o que está acontecendo", async ({ app }) => {
  await app.launch({ documents, delays: { document_bytes: 1500 }, waitForPage: false });
  await expect(app.workspace.locator(".load-note")).toContainText("Abrindo relatorio.pdf");
  await expect(app.page.getByRole("button", { name: "Aumentar zoom" })).toBeDisabled();
  await app.waitForPage();
  await expect(app.workspace.locator(".load-note")).toHaveCount(0);
  await expect(app.page.getByRole("button", { name: "Aumentar zoom" })).toBeEnabled();
});

test("digitar a busca durante a carga não perde letra nem muda de página", async ({ app }) => {
  await app.launch({ documents, delays: { document_bytes: 800 }, waitForPage: false });
  const field = app.page.locator(".search-input");
  await field.click();
  await field.pressSequentially("municipio nnnn", { delay: 100 });
  await app.waitForPage();
  await expect(field).toHaveValue("municipio nnnn");
  await expect(app.page.locator(".page-input")).toHaveValue("1");
});

test("salvar demorado mostra andamento, e o resultado toma o lugar dele", async ({ app }) => {
  await app.launch({ documents, delays: { save_document_copy: 1200 } });
  await app.page.keyboard.press("Control+S");
  await expect(app.page.locator(".toast-progress")).toContainText("Salvando");
  await expect(app.page.locator(".toast-success")).toContainText("Cópia salva em");
  await expect(app.page.locator(".toast-progress")).toHaveCount(0);
});

test("falha que ninguém tratou vira aviso, e o aviso de erro espera ser fechado", async ({
  app,
}) => {
  await app.launch({ documents });
  const { page } = app;
  await page.evaluate(() => {
    window.dispatchEvent(
      new PromiseRejectionEvent("unhandledrejection", { promise: Promise.resolve(), reason: "x" }),
    );
    window.dispatchEvent(
      new ErrorEvent("error", { message: "ResizeObserver loop completed with undelivered" }),
    );
  });
  const toast = page.getByRole("alert").locator(".toast");
  await expect(toast).toHaveCount(1);
  await expect(toast).toContainText("Algo não funcionou.");
  await toast.getByRole("button", { name: "Fechar aviso" }).press("Enter");
  await expect(toast).toHaveCount(0);
  await expect(app.workspace.locator(".viewer-container"), "o foco não se perde").toBeFocused();
});

test("o que o pdf.js interrompe ao fechar um documento não vira aviso", async ({ app }) => {
  await app.launch({ documents });
  const reported = await app.page.evaluate(() => {
    const reason = Object.assign(new Error("Worker was terminated."), { name: "AbortException" });
    return window.dispatchEvent(
      new PromiseRejectionEvent("unhandledrejection", {
        promise: Promise.resolve(),
        reason,
        cancelable: true,
      }),
    );
  });
  expect(reported, "nem o navegador o conta como erro").toBe(false);
  await expect(app.page.getByRole("alert").locator(".toast")).toHaveCount(0);
});

/** Os botões e avisos da área do documento que `selector` cobre, mesmo em parte. */
function coveredBy(app: ViewerApp, selector: string): Promise<string[]> {
  return app.page.evaluate((cover) => {
    const box = document.querySelector<HTMLElement>(cover);
    if (!box?.checkVisibility()) return ["o próprio não aparece"];
    const { left, top, right, bottom } = box.getBoundingClientRect();
    const others = ".toolbar-group > button, .workspace.active :is(button, .notice, .drawer-title)";
    return [...document.querySelectorAll<HTMLElement>(others)]
      .filter((node) => !box.contains(node) && node.checkVisibility({ visibilityProperty: true }))
      .filter((node) => {
        const other = node.getBoundingClientRect();
        const apart =
          other.right <= left || other.left >= right || other.bottom <= top || other.top >= bottom;
        return !apart;
      })
      .map((node) => node.getAttribute("aria-label") ?? node.textContent ?? node.className);
  }, selector);
}

test("em toda largura, a busca e os recados da barra não cobrem botão nem aviso", async ({
  app,
}) => {
  await app.launch({
    documents: [
      {
        name: "assinado.pdf",
        bytes: textPdf("Relatório", 4),
        listing: attached,
        signatures: [
          {
            kind: "signature",
            signer: "Ana Lima",
            signedAt: null,
            reason: null,
            location: null,
            coverage: "whole_document",
          },
        ],
      },
    ],
  });
  const { page } = app;
  await page.keyboard.press("Control+Shift+A");
  await expect(app.workspace.locator(".notice")).toBeVisible();
  for (const width of [720, 800, 900, 1000, 1100, 1200, 1360, 1920]) {
    await page.setViewportSize({ width, height: 600 });
    await page.keyboard.press("Control+F");
    await page.locator(".search-input").fill("inexistente");
    const note = page.locator(".search-box .toolbar-note");
    await expect(note).toHaveText("Nenhuma ocorrência.");
    await settle(app);
    for (const selector of [".search-box", ".search-box .toolbar-note"]) {
      expect(await coveredBy(app, selector), `${selector} em ${width} px`).toEqual([]);
    }
    await expect(page.locator(".search-input")).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Escape");
    await expect(note).toHaveText("");

    await page.locator(".page-input").fill("99");
    await page.keyboard.press("Enter");
    await expect(page.locator(".page-field .toolbar-note")).toContainText("Não há página");
    expect(await coveredBy(app, ".page-field .toolbar-note"), `página, ${width} px`).toEqual([]);
    await page.keyboard.press("Escape");
  }
});

test("a barra não pisca enquanto se digita um termo que não existe", async ({ app }) => {
  await app.launch({ documents: [{ name: "a.pdf", bytes: textPdf("Relatório", 4) }] });
  const { page } = app;
  const field = page.locator(".search-input");
  await field.fill("inexis");
  await expect(page.locator(".toolbar")).toHaveClass(/with-note/);
  await page.evaluate(() => {
    const seen: number[] = [];
    const bar = document.querySelector(".toolbar") as HTMLElement;
    new ResizeObserver(() => seen.push(bar.clientHeight)).observe(bar);
    Object.assign(window, { heights: seen });
  });
  await field.pressSequentially("tente", { delay: 120 });
  await page.waitForTimeout(600);
  const heights = await page.evaluate(() => Reflect.get(window, "heights") as number[]);
  expect(new Set(heights).size).toBe(1);
});

test("a opção que restringe a busca fica à vista no campo, e explica a falta de resultado", async ({
  app,
}) => {
  await app.launch({ documents: [{ name: "a.pdf", bytes: textPdf("Relatório", 4) }] });
  const { page } = app;
  const options = page.getByRole("button", { name: /^Opções de busca/ });
  const note = page.locator(".search-box").getByRole("status");
  await page.locator(".search-input").fill("Relató");
  await expect(page.locator(".search-count")).toHaveText("1 de 4");
  await expect(options).toHaveAccessibleName("Opções de busca");
  await expect(options).not.toHaveClass(/active/);

  await options.click();
  await page.getByRole("menuitemcheckbox", { name: "Palavras inteiras" }).click();
  await expect(options).toHaveAccessibleName("Opções de busca: Palavras inteiras");
  await expect(options).toHaveClass(/active/);
  await expect(note).toHaveText("Nenhuma ocorrência com “Palavras inteiras”.");

  await options.click();
  await page.getByRole("menuitemcheckbox", { name: "Palavras inteiras" }).click();
  await expect(options).toHaveAccessibleName("Opções de busca");
  await expect(note).toHaveText("");
});

test("o recado que some com o foco não tira do lugar o que se está clicando", async ({ app }) => {
  // Só um campo de formulário: um documento sem texto, que põe recado na busca.
  const field = {
    kind: "text" as const,
    name: "n",
    rect: { x: 60, y: 700, width: 300, height: 20 },
  };
  await app.launch({
    documents: [{ name: "a.pdf", bytes: buildPdf({ pages: [{ fields: [field] }] }) }],
  });
  const { page } = app;
  const input = app.workspace.locator(".annotationLayer input");
  const bar = page.locator(".toolbar");
  const press = async (): Promise<void> => {
    await expect(bar).toHaveClass(/with-note/);
    const box = await input.boundingBox();
    if (!box) throw new Error("the field is not on screen");
    // Rente à borda de cima: qualquer deslocamento poria o clique em outro lugar.
    await page.mouse.move(box.x + 40, box.y + 3);
    await page.mouse.down();
    expect(await input.boundingBox(), "com o botão apertado, nada se move").toEqual(box);
    await page.mouse.up();
    await expect(input).toBeFocused();
    await expect(bar, "solto o botão, a linha vazia sai").not.toHaveClass(/with-note/);
  };
  await page.locator(".search-input").click();
  await press();
  await page.locator(".page-input").fill("99");
  await page.keyboard.press("Enter");
  await press();
});

test("o menu comprido passa por cima do aviso, e não por baixo", async ({ app }) => {
  await app.page.setViewportSize({ width: 720, height: 600 });
  await app.launch({
    documents: [
      {
        name: "contrato.pdf",
        bytes: textPdf("Contrato", 3),
        listing: listing({ attachments: [attachment()] }),
      },
    ],
  });
  const notice = app.page.locator(".toast", { hasText: "1 anexo" });
  await expect(notice).toBeVisible();
  await app.page.getByRole("button", { name: "Mais opções" }).click();
  await expect(app.page.getByRole("menu")).toBeVisible();
  const seen = await app.page.evaluate(() => {
    const box = (name: string) =>
      (document.querySelector(name) as HTMLElement).getBoundingClientRect();
    const [menu, toast] = [box(".menu"), box(".toast")];
    const x = (Math.max(menu.left, toast.left) + Math.min(menu.right, toast.right)) / 2;
    const y = (Math.max(menu.top, toast.top) + Math.min(menu.bottom, toast.bottom)) / 2;
    return {
      overlap: menu.right > toast.left && menu.bottom > toast.top,
      onTop: document.elementFromPoint(x, y)?.closest(".menu, .toast")?.classList[0],
    };
  });
  expect(seen).toEqual({ overlap: true, onTop: "menu" });
});
