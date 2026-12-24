import type { ViewerApp } from "./app";
import { expect, test } from "./app";
import { buildPdf, textPdf } from "./pdf";
import { area, goToPage, pageField, settle } from "./view";

const field = (app: ViewerApp) => app.page.getByRole("searchbox", { name: "Buscar no documento" });
const count = (app: ViewerApp) => app.page.locator(".search-count");
const list = (app: ViewerApp) => app.workspace.getByRole("listbox", { name: "Ocorrências" });
const rows = (app: ViewerApp) => list(app).getByRole("option");
const current = (app: ViewerApp) => list(app).getByRole("option", { selected: true });
const active = (app: ViewerApp) => list(app).locator(".active");
const summary = (app: ViewerApp) => app.workspace.locator(".find-summary");
const highlighted = (app: ViewerApp) => app.workspace.locator(".highlight.selected");

/** Três páginas: `i`, `ii` e `1`, com dois limites na segunda e um na terceira. */
const LABELED = buildPdf({
  pageLabels: "<< /Nums [0 << /S /r >> 2 << /S /D >>] >>",
  pages: [
    { lines: ["Apresentação da norma."] },
    { lines: ["O limite global é de 16%.", "O limite anual é menor."] },
    { lines: ["Nenhum limite se aplica à operação."] },
  ],
});

async function openLabeled(app: ViewerApp): Promise<void> {
  await app.launch({ documents: [{ name: "norma.pdf", bytes: LABELED }] });
  await expect(pageField(app)).toHaveValue("i");
}

async function chooseOption(app: ViewerApp, name: string): Promise<void> {
  await app.page.getByRole("button", { name: "Opções de busca" }).click();
  await app.page.getByRole("menu").getByText(name, { exact: true }).click();
}

test("a busca lista cada ocorrência com o trecho, o termo em destaque e a página", async ({
  app,
}) => {
  await openLabeled(app);
  await field(app).fill("limite");
  await expect(rows(app)).toHaveCount(3);
  await expect(summary(app)).toHaveText("3 ocorrências em 2 páginas");
  await expect(rows(app).nth(1)).toHaveAccessibleName(
    /^…limite global é de 16%\. O limite anual é menor\. ?, página ii$/,
  );
  await expect(rows(app).nth(2)).toHaveAccessibleName(
    /^Nenhum limite se aplica à operação\. ?, página 1$/,
  );
  await expect(rows(app).locator("mark")).toHaveText(["limite", "limite", "limite"]);
  await expect(current(app)).toHaveAttribute("aria-posinset", "1");
});

test("o clique leva à ocorrência, que fica destacada, e a leitura segue de lá", async ({ app }) => {
  await openLabeled(app);
  await field(app).fill("limite");
  await rows(app).nth(2).click();
  await expect(pageField(app)).toHaveValue("1");
  await expect(count(app)).toHaveText("3 de 3");
  await expect(current(app)).toHaveAttribute("aria-posinset", "3");
  await expect(highlighted(app)).toBeInViewport();
  await expect(highlighted(app)).toHaveCount(1);
  await expect(area(app)).toBeFocused();
  await settle(app);
  await app.page.keyboard.press("Alt+ArrowLeft");
  await expect(pageField(app), "o salto entra no histórico").toHaveValue("ii");
});

test("pelo teclado: a seta desce do campo à lista, anda por ela, e Enter vai", async ({ app }) => {
  await openLabeled(app);
  await field(app).fill("limite");
  await expect(count(app)).toHaveText("1 de 3");
  await app.page.keyboard.press("ArrowDown");
  await expect(list(app)).toBeFocused();
  await app.page.keyboard.press("ArrowDown");
  await expect(active(app)).toHaveAttribute("aria-posinset", "2");
  const id = await active(app).getAttribute("id");
  await expect(list(app)).toHaveAttribute("aria-activedescendant", id ?? "");
  await expect(count(app), "andar na lista não sai do lugar").toHaveText("1 de 3");
  await app.page.keyboard.press("End");
  await app.page.keyboard.press("Enter");
  await expect(count(app)).toHaveText("3 de 3");
  await expect(pageField(app)).toHaveValue("1");
  await expect(list(app), "quem escolhe pelo teclado segue na lista").toBeFocused();
  await app.page.keyboard.press("Home");
  await app.page.keyboard.press("Enter");
  await expect(count(app)).toHaveText("1 de 3");
});

test("a lista acompanha o F3, e o leitor de tela ouve a posição", async ({ app }) => {
  await app.launch({ documents: [{ name: "longo.pdf", bytes: textPdf("Longo", 5) }] });
  await field(app).fill("operação");
  const spoken = app.page.getByText(/^Ocorrência \d+ de 150$/);
  await expect(spoken).toHaveText("Ocorrência 1 de 150");
  await app.page.keyboard.press("Shift+F3");
  await expect(spoken).toHaveText("Ocorrência 150 de 150");
  await expect(current(app)).toHaveAttribute("aria-posinset", "150");
  await expect(current(app)).toBeInViewport();
  await app.page.keyboard.press("F3");
  await expect(current(app)).toHaveAttribute("aria-posinset", "1");
  await expect(current(app)).toBeInViewport();
});

test("longe da ocorrência atual, F3 segue da página que se lê, e a lista vai junto", async ({
  app,
}) => {
  await app.launch({ documents: [{ name: "longo.pdf", bytes: textPdf("Longo", 30) }] });
  await field(app).fill("operação");
  await expect(summary(app)).toHaveText("900 ocorrências em 30 páginas");
  await goToPage(app, 20);
  await app.page.keyboard.press("F3");
  await expect(count(app)).toHaveText("571 de 900");
  await expect(pageField(app)).toHaveValue("20");
  await expect(current(app)).toHaveAttribute("aria-posinset", "571");
  await expect(current(app)).toBeInViewport();
  // O contrário: da lista, a uma ocorrência longe da página que se lê.
  await goToPage(app, 30);
  await rows(app).first().click();
  await expect(current(app)).toHaveCount(1);
  await expect(pageField(app)).not.toHaveValue("30");
});

test("num documento longo a lista chega aos poucos, e só o que está à vista é desenhado", async ({
  app,
}) => {
  const lines = Array.from({ length: 30 }, (_, line) => `Linha ${line + 1} do limite de crédito`);
  const pages = Array.from({ length: 500 }, () => ({ lines }));
  await app.launch({ documents: [{ name: "longo.pdf", bytes: buildPdf({ pages }) }] });
  // Quem anota é a página: olhar daqui, numa máquina rápida, pode já encontrar a busca no fim.
  const early = await app.workspace.evaluateHandle((workspace) => {
    const seen: string[] = [];
    new MutationObserver(() => {
      const text = workspace.querySelector(".find-summary")?.textContent ?? "";
      if (text.endsWith("até agora…") && workspace.querySelector("[role=option]")) seen.push(text);
    }).observe(workspace, { childList: true, characterData: true, subtree: true });
    return seen;
  });
  await field(app).fill("limite");
  await expect(rows(app).first()).toBeVisible();
  await rows(app).nth(1).click();
  await expect(count(app)).toHaveText(/^2 de /);
  // Ler 500 páginas é trabalho de processador, e o tempo dele é o da máquina.
  await expect(summary(app)).toHaveText("15.000 ocorrências em 500 páginas", { timeout: 20_000 });
  expect(await early.jsonValue(), "os primeiros aparecem antes do fim").not.toHaveLength(0);
  await expect(count(app)).toHaveText("2 de 15000");
  await list(app).press("End");
  await expect(active(app)).toHaveAttribute("aria-posinset", "15000");
  await expect(active(app)).toBeInViewport();
  expect(await rows(app).count()).toBeLessThan(30);
  await list(app).press("Enter");
  await expect(pageField(app)).toHaveValue("500");
});

test("a busca feita no meio do documento abre a lista na ocorrência dali", async ({ app }) => {
  await app.launch({ documents: [{ name: "longo.pdf", bytes: textPdf("Longo", 30) }] });
  await goToPage(app, 20);
  await field(app).fill("operação");
  await expect(count(app)).toHaveText("571 de 900");
  await expect(current(app)).toHaveAttribute("aria-posinset", "571");
  await expect(current(app)).toBeInViewport();
});

test("hífen de fim de linha e acento não quebram o termo nem o trecho", async ({ app }) => {
  const lines = ["Da contratação de opera-", "ções de crédito", "interno."];
  await app.launch({ documents: [{ name: "a.pdf", bytes: buildPdf({ pages: [{ lines }] }) }] });
  await field(app).fill("operacoes de credito interno");
  await expect(rows(app)).toHaveCount(1);
  await expect(rows(app).locator(".find-excerpt")).toHaveText(
    "Da contratação de operações de crédito interno.",
  );
  await expect(rows(app).locator("mark")).toHaveText("operações de crédito interno");
});

test("as opções mudam o que se acha, e a lista vazia diz quais estão ligadas", async ({ app }) => {
  const lines = ["Limite e limites", "limite, sabia", "sábia e sabiá"];
  await app.launch({ documents: [{ name: "a.pdf", bytes: buildPdf({ pages: [{ lines }] }) }] });
  await field(app).fill("limite");
  await expect(rows(app)).toHaveCount(3);
  await chooseOption(app, "Palavras inteiras");
  await expect(rows(app)).toHaveCount(2);
  await chooseOption(app, "Diferenciar maiúsculas");
  await expect(rows(app)).toHaveCount(1);
  await field(app).fill("Sabiá");
  await expect(app.workspace.locator(".find-panel")).toHaveText(
    "Nenhum resultado para “Sabiá”. Opções ligadas: Diferenciar maiúsculas, Palavras inteiras.",
  );
  await chooseOption(app, "Diferenciar maiúsculas");
  await expect(rows(app)).toHaveCount(3);
  await chooseOption(app, "Diferenciar acentos");
  await expect(rows(app)).toHaveCount(1);
  await expect(rows(app).locator("mark")).toHaveText("sabiá");
});

test("sem destacar todas, só a ocorrência atual fica marcada na página", async ({ app }) => {
  await openLabeled(app);
  await field(app).fill("limite");
  await expect(count(app)).toHaveText("1 de 3");
  const all = app.workspace.locator('.page[data-page-number="2"] .highlight');
  await expect(all).toHaveCount(2);
  await chooseOption(app, "Destacar todas");
  await expect(all).toHaveCount(1);
  await expect(all).toHaveClass(/selected/);
  await expect(count(app), "a busca é a mesma").toHaveText("1 de 3");
  await app.page.keyboard.press("F3");
  await expect(count(app)).toHaveText("2 de 3");
  await expect(all).toHaveCount(1);
  await chooseOption(app, "Destacar todas");
  await expect(all).toHaveCount(2);
});

test("a busca traz a lista para a barra, e limpar devolve o que estava lá", async ({ app }) => {
  await openLabeled(app);
  const pages = app.workspace.getByRole("tab", { name: "Páginas" });
  const matches = app.workspace.getByRole("tab", { name: "Busca" });
  await field(app).fill("limite");
  await expect(matches).toHaveAttribute("aria-selected", "true");
  await field(app).press("Escape");
  await expect(pages).toHaveAttribute("aria-selected", "true");

  await field(app).fill("limite");
  await expect(count(app)).toHaveText("1 de 3");
  await pages.click();
  await app.page.keyboard.press("F3");
  await expect(count(app)).toHaveText("2 de 3");
  await expect(pages, "quem escolheu as páginas fica nelas").toHaveAttribute(
    "aria-selected",
    "true",
  );
});

test("com a barra fechada a busca não a abre; o botão da lista, sim", async ({ app }) => {
  await app.launch({
    documents: [{ name: "norma.pdf", bytes: LABELED }],
    settings: { reading: { sidebar: false } },
  });
  const button = app.page.getByRole("button", { name: "Lista de ocorrências" });
  await field(app).fill("limite");
  await expect(count(app)).toHaveText("1 de 3");
  await expect(list(app)).toBeHidden();
  await button.click();
  await expect(rows(app)).toHaveCount(3);
  await expect(button).toHaveAttribute("aria-pressed", "true");
  await button.click();
  await expect(list(app)).toBeHidden();
});

test("sem texto e sem busca, a lista diz por que está vazia", async ({ app }) => {
  await openLabeled(app);
  const panel = app.workspace.locator(".find-panel");
  await app.workspace.getByRole("tab", { name: "Busca" }).click();
  await expect(panel).toHaveText("Digite no campo de busca, e as ocorrências aparecem aqui.");
});

test("num documento digitalizado, a lista repete o aviso da barra", async ({ app }) => {
  await app.launch({ documents: [{ name: "a.pdf", bytes: buildPdf({ pages: [{}, {}] }) }] });
  await expect(area(app)).toHaveAttribute("aria-description", /digitalizado/);
  await app.workspace.getByRole("tab", { name: "Busca" }).click();
  await field(app).fill("limite");
  const notice = "Este PDF é uma imagem: não há texto para buscar.";
  await expect(app.workspace.locator(".find-panel")).toHaveText(notice);
  await expect(app.page.locator(".toolbar").getByText(notice)).toBeVisible();
});

test("na janela estreita, a seta do campo abre a lista e leva o foco a ela", async ({ app }) => {
  await app.page.setViewportSize({ width: 1000, height: 700 });
  await openLabeled(app);
  await field(app).fill("limite");
  await expect(count(app)).toHaveText("1 de 3");
  await expect(list(app)).toBeHidden();
  await field(app).press("ArrowDown");
  await expect(list(app)).toBeFocused();
  await expect(current(app)).toBeInViewport();
  await app.page.keyboard.press("End");
  await app.page.keyboard.press("Enter");
  await expect(count(app)).toHaveText("3 de 3");
});

for (const width of [1100, 1000]) {
  test(`a ${width} px, com a gaveta no lugar dela, a lista de ocorrências ainda se abre`, async ({
    app,
  }) => {
    await openLabeled(app);
    await app.page.setViewportSize({ width, height: 700 });
    const button = app.page.getByRole("button", { name: "Lista de ocorrências" });
    const drawer = app.workspace.locator(".drawer");
    await field(app).fill("limite");
    await expect(count(app)).toHaveText("1 de 3");
    await expect(list(app), "a barra lateral já estava aberta").toBeInViewport();
    await app.page.keyboard.press("Control+Shift+A");
    await expect(drawer).toBeInViewport();
    await expect(list(app)).toBeHidden();
    await expect(button, "pedida, mas fora da vista").toHaveAttribute("aria-pressed", "false");

    await button.click();
    await expect(list(app)).toBeInViewport();
    await expect(drawer).not.toBeInViewport();
    await expect(button).toHaveAttribute("aria-pressed", "true");

    await app.page.keyboard.press("Control+Shift+A");
    await expect(list(app)).toBeHidden();
    await field(app).press("ArrowDown");
    await expect(list(app), "e a seta do campo também a traz").toBeFocused();
    await expect(drawer).not.toBeInViewport();
    await app.page.keyboard.press("End");
    await app.page.keyboard.press("Enter");
    await expect(count(app)).toHaveText("3 de 3");
  });
}

test("em toda largura, o termo digitado aparece inteiro ao lado da contagem", async ({ app }) => {
  await app.launch({ documents: [{ name: "longo.pdf", bytes: textPdf("Longo", 40) }] });
  await app.page.keyboard.press("Control+F");
  await field(app).fill("operação");
  await expect(count(app)).toHaveText("1 de 1200");
  for (const width of [720, 860, 960, 1024, 1100, 1280, 1600]) {
    await app.page.setViewportSize({ width, height: 600 });
    await expect(field(app)).toBeInViewport({ ratio: 1 });
    await expect
      .poll(() => field(app).evaluate((input) => input.scrollWidth - input.clientWidth), `${width}`)
      .toBe(0);
  }
});
