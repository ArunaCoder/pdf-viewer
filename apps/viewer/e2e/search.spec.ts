import type { ViewerApp } from "./app";
import { expect, test } from "./app";
import { buildPdf, textPdf } from "./pdf";
import { area, goToPage, pageField, settle } from "./view";

const field = (app: ViewerApp) => app.page.getByRole("searchbox", { name: "Buscar no documento" });
const count = (app: ViewerApp) => app.page.locator(".search-count");

test("limpar a busca apaga a contagem, e ela não volta sozinha", async ({ app }) => {
  await app.launch({ documents: [{ name: "relatorio.pdf", bytes: textPdf("Relatório", 4) }] });
  await field(app).fill("operação");
  await expect(count(app)).toHaveText("1 de 120");
  // O que o pdf.js responde ao fim da busca chega depois de ela já ter sido limpa.
  await app.page.evaluate(() => {
    const seen: string[] = [];
    const target = document.querySelector(".search-count");
    new MutationObserver(() => seen.push(target?.textContent ?? "")).observe(target as Element, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    Object.assign(window, { seenCounts: seen });
  });
  await field(app).press("Escape");
  await expect(count(app)).toHaveText("");
  await app.page.waitForTimeout(400);
  await expect(count(app)).toHaveText("");
  const seen = await app.page.evaluate(() => Reflect.get(window, "seenCounts") as string[]);
  expect(seen.filter((text) => text !== "")).toEqual([]);
});

test("um termo que não existe não herda a contagem do anterior", async ({ app }) => {
  await app.launch({ documents: [{ name: "relatorio.pdf", bytes: textPdf("Relatório", 4) }] });
  await field(app).fill("operação");
  await expect(count(app)).toHaveText("1 de 120");
  await field(app).fill("operaçãoxyz");
  await expect(count(app)).toHaveText("0");
});

test("cada aba guarda a própria busca, com o texto digitado e a contagem", async ({ app }) => {
  await app.launch({
    documents: [
      { name: "primeiro.pdf", bytes: textPdf("Primeiro", 3) },
      { name: "segundo.pdf", bytes: textPdf("Segundo", 5) },
    ],
  });
  await field(app).fill("Segundo");
  await expect(count(app)).toHaveText("1 de 5");
  await app.tab("primeiro.pdf").click();
  await expect(field(app)).toHaveValue("");
  await expect(count(app)).toHaveText("");
  await field(app).fill("limites");
  await expect(count(app)).toHaveText("1 de 90");

  await app.tab("segundo.pdf").click();
  await expect(field(app)).toHaveValue("Segundo");
  await expect(count(app)).toHaveText("1 de 5");
  await field(app).press("Enter");
  await expect(count(app)).toHaveText("2 de 5");
  await expect(pageField(app)).toHaveValue("2");
});

test("a busca em documento longo não refaz as abas", async ({ app }) => {
  await app.launch({ documents: [{ name: "longo.pdf", bytes: textPdf("Longo", 150) }] });
  await app.page.evaluate(() => {
    const changes = { count: 0 };
    new MutationObserver((records) => {
      changes.count += records.length;
    }).observe(document.querySelector(".tabs") as Element, { childList: true, subtree: true });
    Object.assign(window, { tabChanges: changes });
  });
  await field(app).fill("Longo, página");
  await expect(count(app)).toHaveText("1 de 150");
  const changes = await app.page.evaluate(() => Reflect.get(window, "tabChanges").count as number);
  expect(changes).toBe(0);
});

test("os resultados aparecem com a cor do app, e o atual se destaca dos outros", async ({
  app,
}) => {
  await app.launch({ documents: [{ name: "relatorio.pdf", bytes: textPdf("Relatório", 2) }] });
  await field(app).fill("operação");
  const colorOf = (selector: string) =>
    app.workspace
      .locator(selector)
      .first()
      .evaluate((element) => getComputedStyle(element).backgroundColor);
  await expect(app.workspace.locator(".highlight.selected").first()).toBeVisible();
  expect(await colorOf(".highlight.selected")).toBe("rgba(217, 70, 239, 0.35)");
  expect(await colorOf(".highlight:not(.selected)")).toBe("rgba(168, 85, 247, 0.3)");
  await expect(app.workspace.locator(".highlight.selected").first()).toHaveCSS(
    "outline",
    "2px solid rgb(192, 38, 211)",
  );
});

test("a volta da busca devolve à página em que se lia", async ({ app }) => {
  await app.launch({ documents: [{ name: "relatorio.pdf", bytes: textPdf("Relatório", 12) }] });
  await field(app).fill("Relatório, página 10");
  await expect(pageField(app)).toHaveValue("10");
  await settle(app);
  await app.page.keyboard.press("Alt+ArrowLeft");
  await expect(pageField(app)).toHaveValue("1");
});

test("o resultado que chega com a aba oculta aparece quando ela volta", async ({ app }) => {
  const pages = Array.from({ length: 300 }, (_, index) => ({
    lines: [index === 289 ? "achado aqui" : `folha ${index + 1}`],
  }));
  await app.launch({
    documents: [
      { name: "outro.pdf", bytes: textPdf("Outro", 1) },
      { name: "longo.pdf", bytes: buildPdf({ pages }) },
    ],
  });
  await field(app).fill("achado");
  await app.tab("outro.pdf").click();
  // Tempo de a busca terminar sem ninguém ver.
  await app.page.waitForTimeout(3000);
  await app.tab("longo.pdf").click();
  await expect(app.workspace.locator(".highlight.selected")).toBeInViewport();
  await expect(count(app)).toHaveText("1 de 1");
  await expect(pageField(app)).toHaveValue("290");
  await settle(app);
  await app.page.keyboard.press("Alt+ArrowLeft");
  await expect(pageField(app)).toHaveValue("1");
});

test.describe("sair da busca", () => {
  const rect = { x: 60, y: 600, width: 200, height: 24 };
  const links = [{ rect, url: "https://exemplo.com.br" }];
  const pages = Array.from({ length: 6 }, (_, index) => ({
    lines: ["Cláusula", index === 3 ? "O foro eleito é o de Olinda." : "Nada consta."],
    links,
  }));

  /** O que está selecionado, o texto em foco e a página dele. */
  const place = (app: ViewerApp) =>
    app.page.evaluate(() => ({
      selected: document.getSelection()?.toString() ?? "",
      focused: document.activeElement?.textContent ?? "",
      page: document.activeElement?.closest<HTMLElement>(".page")?.dataset.pageNumber,
    }));

  test("deixa a leitura e o Tab na ocorrência, que fica selecionada", async ({ app }) => {
    await app.launch({ documents: [{ name: "contrato.pdf", bytes: buildPdf({ pages }) }] });
    await app.page.keyboard.press("Control+f");
    await field(app).fill("foro eleito");
    await field(app).press("Enter");
    await expect(pageField(app)).toHaveValue("4");
    await settle(app);
    const top = await area(app).evaluate(({ scrollTop }) => scrollTop);
    await field(app).press("Escape");
    await expect(app.workspace.locator(".highlight")).toHaveCount(0);
    expect(await place(app)).toEqual({
      selected: "foro eleito",
      focused: "O foro eleito é o de Olinda.",
      page: "4",
    });
    expect(await area(app).evaluate(({ scrollTop }) => scrollTop), "a página não rola").toBe(top);
    await app.page.keyboard.press("Tab");
    expect(await place(app), "o Tab segue para o link da mesma página").toMatchObject({
      page: "4",
    });
    await expect(app.workspace.locator(".page[data-page-number='4'] a")).toBeFocused();
  });

  test("a ocorrência que passa de uma linha à outra fica inteira na seleção", async ({ app }) => {
    const split = [{ lines: ["Fica eleito o foro da", "comarca de", "Olinda para tudo."] }];
    await app.launch({ documents: [{ name: "a.pdf", bytes: buildPdf({ pages: split }) }] });
    await field(app).fill("foro da comarca de Olinda");
    await expect(count(app)).toHaveText("1 de 1");
    await settle(app);
    await field(app).press("Escape");
    const { selected, focused } = await place(app);
    expect(selected.split(/\s+/).join(" ")).toBe("foro da comarca de Olinda");
    expect(focused).toBe("Fica eleito o foro da");
  });

  test("quem já rolou para longe da ocorrência continua onde está", async ({ app }) => {
    await app.launch({ documents: [{ name: "contrato.pdf", bytes: buildPdf({ pages }) }] });
    await field(app).fill("foro eleito");
    await expect(pageField(app)).toHaveValue("4");
    await settle(app);
    await goToPage(app, 1);
    await settle(app);
    await app.page.keyboard.press("Control+f");
    await field(app).press("Escape");
    await expect(area(app)).toBeFocused();
    expect((await place(app)).selected).toBe("");
  });

  test("com uma ferramenta de anotar, nada fica selecionado para ela marcar", async ({ app }) => {
    await app.launch({ documents: [{ name: "contrato.pdf", bytes: buildPdf({ pages }) }] });
    await app.page.keyboard.press("Control+e");
    await field(app).fill("Cláusula");
    await expect(count(app)).toHaveText("1 de 6");
    await field(app).press("Escape");
    await expect(area(app)).toBeFocused();
    expect((await place(app)).selected).toBe("");
  });
});
