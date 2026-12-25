import type { BrowserContext } from "@playwright/test";

import {
  annotationsIn,
  bar,
  drag,
  editors,
  pickTool,
  png,
  save,
  selectBetween,
  selectLine,
  titlePoint,
  tool,
  unsavedMark,
} from "./annotating";
import { expect, test, ViewerApp } from "./app";
import { buildPdf, textPdf } from "./pdf";
import { area, goToPage, pageAt } from "./view";

const NAME = "oficio.pdf";
const TITLE = "Ofício, página 1";
/** Tudo é permitido, menos anotar e preencher. */
const NO_ANNOTATIONS = -36;

/** Um ofício já com um realce no título e um texto no alto da página, feitos noutra janela. */
async function annotated(context: BrowserContext): Promise<Buffer> {
  const app = new ViewerApp(await context.newPage());
  await app.launch({ documents: [{ name: NAME, bytes: textPdf("Ofício", 3) }] });
  await selectLine(app, TITLE);
  await app.page.keyboard.press("Control+h");
  await expect(editors(app, "highlight")).toHaveCount(1);
  await app.page.keyboard.press("Control+e");
  await pickTool(app, "Texto");
  await pageAt(app, 1).click({ position: { x: 300, y: 40 } });
  await expect(editors(app, "freeText")).toHaveCount(1);
  await app.page.keyboard.type("Revisão");
  await app.page.keyboard.press("Escape");
  const bytes = await save(app);
  await app.page.close();
  return bytes;
}

test("abrir a barra num documento já anotado não conta como alteração, e fechar também não", async ({
  app,
  context,
}) => {
  await app.launch({ documents: [{ name: NAME, bytes: await annotated(context) }] });
  await app.page.keyboard.press("Control+e");
  await expect(editors(app, "highlight")).toHaveCount(1);
  await expect(editors(app, "freeText")).toHaveCount(1);
  await expect(bar(app)).toHaveAttribute("aria-busy", "false");
  await expect(unsavedMark(app, NAME)).toHaveCount(0);
  await bar(app).getByRole("button", { name: "Fechar a barra de anotação" }).click();
  await expect(bar(app)).toBeHidden();
  await expect(unsavedMark(app, NAME)).toHaveCount(0);

  // A primeira alteração depois disso conta, mesmo com as do arquivo já carregadas.
  await selectBetween(app, TITLE, TITLE);
  await app.page.keyboard.press("Control+h");
  await expect(unsavedMark(app, NAME)).toBeVisible();
});

test("o realce que já estava no arquivo muda de cor e é apagado pelo menu, na leitura", async ({
  app,
  context,
}) => {
  await app.launch({ documents: [{ name: NAME, bytes: await annotated(context) }] });
  const openMenu = async () =>
    pageAt(app, 1).click({ button: "right", position: await titlePoint(app) });
  await openMenu();
  await expect(app.page.getByRole("menuitemradio", { name: "Amarelo" })).toBeChecked();
  await app.page.getByRole("menuitemradio", { name: "Verde" }).click();
  await expect(unsavedMark(app, NAME)).toBeVisible();
  await expect(bar(app)).toBeHidden();
  const green = (await annotationsIn(await save(app))).filter(
    ({ subtype }) => subtype === "Highlight",
  );
  expect(green.map(({ color }) => color)).toEqual([[143, 240, 164]]);

  await openMenu();
  await app.page.getByRole("menuitem", { name: "Apagar" }).click();
  const left = await annotationsIn(await save(app));
  expect(left.map(({ subtype }) => subtype)).toEqual(["FreeText"]);
});

test("anotação sem cor declarada ou malformada não impede de anotar o documento", async ({
  app,
}) => {
  const at = (y: number) => ({ x: 71, y, width: 102, height: 16 });
  const marks = [
    { subtype: "Highlight", rect: at(700) },
    { subtype: "Ink", rect: at(650) },
    { subtype: "Highlight", rect: at(600), shape: "missing" },
    { subtype: "Ink", rect: at(550), shape: "missing" },
    { subtype: "Ink", rect: at(530), shape: "empty" },
    { subtype: "Highlight", rect: at(500) },
  ] as const;
  const bytes = buildPdf({
    pages: [{ lines: [TITLE], marks: marks.map((mark) => ({ ...mark })) }],
  });
  await app.launch({ documents: [{ name: NAME, bytes }] });
  await app.page.keyboard.press("Control+e");
  await expect(bar(app)).toHaveAttribute("aria-busy", "false");
  await expect(editors(app, "highlight")).toHaveCount(2);
  await expect(editors(app, "ink")).toHaveCount(1);
  await expect(unsavedMark(app, NAME)).toHaveCount(0);

  await selectBetween(app, TITLE, TITLE);
  await app.page.keyboard.press("Control+h");
  await expect(editors(app, "highlight")).toHaveCount(3);
  const kinds = async (file: Buffer) =>
    (await annotationsIn(file)).map(({ subtype }) => subtype).sort();
  expect(await kinds(await save(app)), "as que já havia continuam lá").toEqual(
    ["Highlight", ...(await kinds(bytes))].sort(),
  );
});

test("o balão do comentário não cobre o menu do botão direito", async ({ app }) => {
  const lines = [TITLE, ...Array.from({ length: 30 }, () => "Texto da página")];
  const mark = {
    subtype: "Highlight",
    rect: { x: 71, y: 766, width: 102, height: 16 },
    text: "Conferir com a União antes de assinar. ".repeat(8),
    color: [1, 0.8, 0.2],
  } as const;
  const bytes = buildPdf({ pages: [{ lines, marks: [{ ...mark, color: [...mark.color] }] }] });
  await app.launch({ documents: [{ name: NAME, bytes }] });
  const position = await titlePoint(app);
  await pageAt(app, 1).hover({ position });
  const balloon = app.workspace.locator("#commentPopup, .popup").filter({ hasText: "União" });
  await expect(balloon.first(), "o balão está aberto sob o mouse").toBeVisible();
  await pageAt(app, 1).click({ button: "right", position });
  const items = app.page.locator('[role="menu"] [role^="menuitem"]');
  await expect(items.first()).toBeVisible();
  const covered = await items.evaluateAll((nodes) =>
    nodes
      .filter((node) => {
        const box = node.getBoundingClientRect();
        const top = document.elementFromPoint(box.right - 4, box.y + box.height / 2);
        return !node.contains(top);
      })
      .map((node) => node.textContent),
  );
  expect(covered).toEqual([]);
});

test("o clique duplo no texto que já estava no arquivo abre a edição dele", async ({
  app,
  context,
}) => {
  await app.launch({ documents: [{ name: NAME, bytes: await annotated(context) }] });
  await app.workspace.locator(".freeTextAnnotation").dblclick();
  await expect(tool(app, "Selecionar")).toHaveAttribute("aria-pressed", "true");
  const text = app.workspace.locator(".freeTextEditor [contenteditable=true]");
  await expect(text).toBeFocused();
  await app.page.keyboard.press("End");
  await app.page.keyboard.type(" concluída");
  await app.page.keyboard.press("Escape");
  const notes = (await annotationsIn(await save(app))).filter(
    ({ subtype }) => subtype === "FreeText",
  );
  expect(notes.map(({ contents }) => contents)).toEqual(["Revisão concluída"]);
});

/** Escreve no ritmo de uma pessoa: dá tempo de a tela se ajustar no meio. */
const write = (app: ViewerApp, text: string) => app.page.keyboard.type(text, { delay: 60 });

test("com o zoom ajustado, a barra que se abre e a janela que muda não interrompem quem escreve", async ({
  app,
  context,
}) => {
  await app.launch({
    documents: [{ name: NAME, bytes: await annotated(context) }],
    settings: { reading: { zoom: "page-fit" } },
  });
  const pageWidth = () => pageAt(app, 1).evaluate((page) => page.getBoundingClientRect().width);
  await expect(app.workspace.locator(".freeTextAnnotation")).toBeVisible();
  const before = await pageWidth();
  // A barra tira altura da página inteira, que se ajusta.
  await app.workspace.locator(".freeTextAnnotation").dblclick();
  const text = app.workspace.locator(".freeTextEditor [contenteditable=true]");
  await expect(text).toBeFocused();
  await app.page.keyboard.press("End");
  await write(app, " concluída");
  await app.page.setViewportSize({ width: 1280, height: 600 });
  await write(app, " hoje");
  await expect(text).toHaveText("Revisão concluída hoje");
  await app.page.keyboard.press("Escape");
  await expect.poll(pageWidth, "o ajuste espera, mas vem").toBeLessThan(before * 0.9);
  const notes = (await annotationsIn(await save(app))).filter(
    ({ subtype }) => subtype === "FreeText",
  );
  expect(notes.map(({ contents }) => contents)).toEqual(["Revisão concluída hoje"]);
});

test("documento cujo autor não deixa anotar: explica e não oferece", async ({ app }) => {
  await app.launch({
    documents: [{ name: NAME, bytes: textPdf("Ofício", 2, { permissions: NO_ANNOTATIONS }) }],
  });
  const reason = app.page.getByRole("dialog", { name: "Anotação não permitida" });
  await app.page.getByRole("button", { name: "Anotar", exact: true }).click();
  await expect(reason).toBeVisible();
  await app.page.keyboard.press("Enter");
  await expect(reason).toHaveCount(0);
  await expect(bar(app)).toBeHidden();

  await selectBetween(app, TITLE, TITLE);
  await pageAt(app, 1).click({ button: "right", position: await titlePoint(app) });
  await expect(app.page.getByRole("menuitem", { name: "Copiar", exact: true })).toBeVisible();
  await expect(app.page.getByRole("menuitem", { name: "Amarelo" })).toHaveCount(0);
  await app.page.keyboard.press("Escape");
  await app.page.keyboard.press("Control+h");
  await expect(reason).toBeVisible();
  await expect(editors(app, "highlight")).toHaveCount(0);
});

test("a tecla dada numa aba não mexe nas anotações da outra, e a ferramenta espera a volta", async ({
  app,
}) => {
  await app.launch({
    documents: [
      { name: NAME, bytes: textPdf("Ofício", 2) },
      { name: "outro.pdf", bytes: textPdf("Outro", 2) },
    ],
  });
  await app.tab(NAME).click();
  await app.waitForPage();
  await app.page.keyboard.press("Control+e");
  await pickTool(app, "Desenhar");
  await drag(app, 1, [100, 100], [300, 220]);
  await pickTool(app, "Selecionar");
  await editors(app, "ink").click();
  await app.tab("outro.pdf").click();
  await app.waitForPage();
  await area(app).focus();
  await app.page.keyboard.press("Delete");
  await app.page.keyboard.press("Control+z");
  await app.tab(NAME).click();
  await expect(editors(app, "ink")).toHaveCount(1);
  await expect(tool(app, "Selecionar")).toHaveAttribute("aria-pressed", "true");
  await expect(unsavedMark(app, "outro.pdf")).toHaveCount(0);
});

test("fechar com um texto ainda em digitação pergunta, e salvar leva o texto", async ({ app }) => {
  await app.launch({ documents: [{ name: NAME, bytes: textPdf("Ofício", 2) }] });
  await app.page.keyboard.press("Control+e");
  await pickTool(app, "Texto");
  await pageAt(app, 1).click({ position: { x: 300, y: 40 } });
  await expect(editors(app, "freeText")).toHaveCount(1);
  await app.page.keyboard.type("Pendência");
  await expect(unsavedMark(app, NAME)).toBeVisible();
  await app.page.keyboard.press("Control+w");
  const question = app.page.getByRole("dialog", { name: "Salvar as alterações?" });
  await question.getByRole("button", { name: "Salvar" }).last().click();
  await expect.poll(async () => (await app.calls("save_document")).length).toBe(1);
  const body = (await app.calls("save_document")).at(-1)?.body ?? "";
  const [note] = await annotationsIn(Buffer.from(body, "base64"));
  expect(note?.contents).toBe("Pendência");
});

test("anotando, a busca copia e cola como sempre, e as setas sem seleção rolam a página", async ({
  app,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await app.launch({ documents: [{ name: NAME, bytes: textPdf("Ofício", 3) }] });
  await app.page.keyboard.press("Control+e");
  await pickTool(app, "Selecionar");
  await area(app).focus();
  await app.page.keyboard.press("ArrowDown");
  await expect.poll(() => area(app).evaluate(({ scrollTop }) => scrollTop)).toBeGreaterThan(0);
  await app.page.keyboard.press("Control+f");
  await app.page.keyboard.type("limites");
  await app.page.keyboard.press("Control+a");
  await app.page.keyboard.press("Control+c");
  await app.page.keyboard.press("End");
  await app.page.keyboard.press("Control+v");
  await expect(app.page.getByRole("searchbox")).toHaveValue("limiteslimites");
  await expect(editors(app, "freeText")).toHaveCount(0);
});

/**
 * Segura o que o pdf.js deixa para daqui a pouco, como faz uma máquina ocupada, até a função
 * devolvida o soltar.
 */
async function holdTimers(app: ViewerApp): Promise<() => Promise<void>> {
  await app.page.evaluate(() => {
    const later = window.setTimeout.bind(window);
    const held: (() => void)[] = [];
    window.setTimeout = ((work: () => void, delay = 0, ...args: unknown[]) => {
      if (delay > 0) return later(work, delay, ...args);
      held.push(work);
      return 0;
    }) as typeof window.setTimeout;
    window.addEventListener("release-timers", () => {
      for (const work of held.splice(0)) work();
    });
  });
  return () => app.page.evaluate(() => void window.dispatchEvent(new Event("release-timers")));
}

test("numa máquina ocupada, o que se digita logo depois do clique entra inteiro e na ordem", async ({
  app,
}) => {
  await app.launch({ documents: [{ name: NAME, bytes: textPdf("Ofício", 2) }] });
  // Com outra anotação na página, a nova precisa trocar de lugar com ela.
  await selectLine(app, TITLE);
  await app.page.keyboard.press("Control+h");
  await app.page.keyboard.press("Control+e");
  await pickTool(app, "Texto");
  const release = await holdTimers(app);
  await pageAt(app, 1).click({ position: { x: 300, y: 400 } });
  await expect(editors(app, "freeText")).toHaveCount(1);
  for (const piece of ["Conferir", " o prazo", " hoje"]) {
    await app.page.keyboard.type(piece);
    await release();
  }
  await app.page.keyboard.press("Escape");
  await release();
  const notes = (await annotationsIn(await save(app))).filter(
    ({ subtype }) => subtype === "FreeText",
  );
  expect(notes.map(({ contents }) => contents)).toEqual(["Conferir o prazo hoje"]);
});

test("numa máquina ocupada, abrir a barra e fechar logo em seguida volta à leitura", async ({
  app,
  context,
}) => {
  await app.launch({ documents: [{ name: NAME, bytes: await annotated(context) }] });
  const note = app.workspace.locator(".freeTextAnnotation");
  await expect(note).toBeVisible();
  const release = await holdTimers(app);
  const sheet = pageAt(app, 1);
  const editorCame = await sheet.evaluateHandle((page) => {
    for (const canvas of page.querySelectorAll("canvas")) canvas.dataset.before = "";
    const came = { yet: false };
    new MutationObserver(() => {
      came.yet ||= page.querySelector(".freeTextEditor") !== null;
    }).observe(page, { childList: true, subtree: true });
    return came;
  });
  await app.page.keyboard.press("Control+e");
  // A página se redesenhou para o modo de anotar, que só vale daqui a pouco: fecha-se nesse meio.
  await expect(sheet.locator("canvas[data-before]")).toHaveCount(0);
  await app.page.keyboard.press("Control+e");
  await release();
  await expect.poll(() => editorCame.evaluate(({ yet }) => yet)).toBe(true);
  await expect(editors(app, "freeText")).toHaveCount(0);
  await expect(note).toBeVisible();
  await expect(bar(app)).toBeHidden();
});

test("numa máquina ocupada, toda seta move a anotação, e nenhuma rola a página", async ({
  app,
}) => {
  await app.launch({ documents: [{ name: NAME, bytes: textPdf("Ofício", 2) }] });
  await selectLine(app, TITLE);
  await app.page.keyboard.press("Control+h");
  await app.page.keyboard.press("Control+e");
  await pickTool(app, "Desenhar");
  await drag(app, 1, [100, 200], [300, 320]);
  await pickTool(app, "Selecionar");
  await editors(app, "ink").click();
  const top = () =>
    editors(app, "ink").evaluate((node) => {
      const page = node.closest(".page")?.getBoundingClientRect();
      return node.getBoundingClientRect().top - (page?.top ?? 0);
    });
  const scrolled = () => area(app).evaluate(({ scrollTop }) => scrollTop);
  const [start, position] = [await top(), await scrolled()];
  const release = await holdTimers(app);
  await app.page.keyboard.press("Control+ArrowDown");
  const step = (await top()) - start;
  expect(step).toBeGreaterThan(5);
  for (let press = 0; press < 4; press += 1) {
    await release();
    await app.page.keyboard.press("Control+ArrowDown");
  }
  expect((await top()) - start).toBeCloseTo(5 * step, 0);
  expect(await scrolled()).toBe(position);
});

test("cada ferramenta passa por cima das anotações dos outros tipos", async ({ app }) => {
  await app.launch({
    documents: [{ name: NAME, bytes: textPdf("Ofício", 2) }],
    image: png(400, 200),
  });
  await app.page.keyboard.press("Control+e");
  await bar(app).getByRole("button", { name: "Inserir imagem" }).click();
  const image = editors(app, "stamp");
  await expect(image.locator("canvas")).toBeVisible();
  const [left, top] = await image.evaluate((node) => {
    const page = node.closest(".page")?.getBoundingClientRect();
    const box = node.getBoundingClientRect();
    return [box.left - (page?.left ?? 0), box.top - (page?.top ?? 0)] as const;
  });
  await pickTool(app, "Desenhar");
  await drag(app, 1, [left + 40, top + 40], [left + 140, top + 80]);
  await pickTool(app, "Texto");
  await expect(editors(app, "ink")).toHaveCount(1);
  await pageAt(app, 1).click({ position: { x: left + 60, y: top + 120 } });
  await expect(editors(app, "freeText")).toHaveCount(1);
  await app.page.keyboard.type("Sobre a imagem");
  await pickTool(app, "Selecionar");
  await image.click({ position: { x: 8, y: 8 } });
  await expect(image).toHaveClass(/selectedEditor/);
});

test("a anotação continua na página depois de ela sair da tela e voltar", async ({ app }) => {
  await app.launch({ documents: [{ name: NAME, bytes: textPdf("Ofício", 40) }] });
  await selectLine(app, TITLE);
  await app.page.keyboard.press("Control+h");
  await expect(editors(app, "highlight")).toHaveCount(1);
  // O pdf.js guarda as últimas dez páginas desenhadas: é preciso passar por mais que isso.
  for (let page = 6; page <= 40; page += 2) {
    await goToPage(app, page);
    await expect(pageAt(app, page).locator("canvas")).toBeVisible();
  }
  await expect(pageAt(app, 1).locator("canvas")).toHaveCount(0);
  await goToPage(app, 1);
  await expect(editors(app, "highlight")).toBeVisible();
  await expect(app.workspace.locator(".canvasWrapper svg.highlight").first()).toBeVisible();
});

test("a barra tem a mesma altura em toda ferramenta e cabe na janela de 720 px", async ({
  app,
}) => {
  await app.launch({ documents: [{ name: NAME, bytes: textPdf("Ofício", 2) }] });
  await app.page.keyboard.press("Control+e");
  for (const width of [1440, 1200, 960, 720]) {
    await app.page.setViewportSize({ width, height: 700 });
    const heights = new Set<number>();
    for (const name of ["Selecionar", "Realçar", "Texto", "Desenhar"]) {
      await pickTool(app, name);
      const { height, cut } = await bar(app).evaluate((node) => {
        const box = node.getBoundingClientRect();
        const cut = [...node.querySelectorAll("button, input, .annotation-hint")]
          .filter((child) => child.getClientRects().length > 0)
          .filter((child) => {
            const { left, right, top, bottom } = child.getBoundingClientRect();
            return left < box.left || right > box.right || top < box.top || bottom > box.bottom;
          })
          .map((child) => child.outerHTML);
        return { height: box.height, cut };
      });
      expect(cut, `${name} em ${width} px`).toEqual([]);
      heights.add(height);
    }
    expect(heights.size, `a página não pula em ${width} px`).toBe(1);
  }
});

test("no alto contraste do sistema, cada cor continua a ser a sua, e a página não ganha moldura", async ({
  app,
}) => {
  await app.launch({ documents: [{ name: NAME, bytes: textPdf("Ofício", 2) }] });
  await app.page.keyboard.press("Control+e");
  await pickTool(app, "Desenhar");
  await drag(app, 1, [100, 200], [300, 320]);
  await pickTool(app, "Texto");
  await app.page.emulateMedia({ forcedColors: "active" });
  const seen = await bar(app).evaluate((node) =>
    [...node.querySelectorAll(".swatch")].map((swatch) => getComputedStyle(swatch).backgroundColor),
  );
  expect(new Set(seen).size).toBe(seen.length);
  await expect(editors(app, "ink")).toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
});

test("pelo teclado, o foco vai à ferramenta ao abrir, e F6 passa pela barra", async ({ app }) => {
  await app.launch({ documents: [{ name: NAME, bytes: textPdf("Ofício", 2) }] });
  await area(app).focus();
  await app.page.keyboard.press("Control+e");
  await expect(tool(app, "Realçar")).toBeFocused();
  await app.page.keyboard.press("F6");
  await expect(area(app).locator(":focus").or(area(app))).toBeVisible();
  await app.page.keyboard.press("Shift+F6");
  await expect(bar(app).locator(":focus")).toHaveCount(1);
  await app.page.keyboard.press("Escape");
  await expect(bar(app)).toBeHidden();
  await expect(area(app)).toBeFocused();
});

test("na leitura noturna, o texto anotado se inverte com o papel", async ({ app }) => {
  await app.launch({
    documents: [{ name: NAME, bytes: textPdf("Ofício", 2) }],
    settings: { reading: { nightMode: true } },
  });
  await app.page.keyboard.press("Control+e");
  await pickTool(app, "Texto");
  await pageAt(app, 1).click({ position: { x: 300, y: 40 } });
  await expect(editors(app, "freeText")).toHaveCount(1);
  await app.page.keyboard.type("Nota");
  await app.page.keyboard.press("Escape");
  await pickTool(app, "Selecionar");
  const brightest = await app.page.evaluate(
    async (data) => {
      const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
      const image = await createImageBitmap(new Blob([bytes]));
      const canvas = new OffscreenCanvas(image.width, image.height);
      const context = canvas.getContext("2d");
      context?.drawImage(image, 0, 0);
      const pixels = context?.getImageData(0, 0, image.width, image.height).data ?? [];
      return Math.max(...pixels.filter((_, index) => index % 4 === 1));
    },
    (await editors(app, "freeText").screenshot()).toString("base64"),
  );
  expect(brightest, "letra clara sobre o papel escuro").toBeGreaterThan(180);
});
