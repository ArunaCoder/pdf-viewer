import type { ViewerApp } from "./app";
import { expect, test } from "./app";
import { type OutlineEntry, textPdf } from "./pdf";
import { area, chooseView, goToPage, pageField, settle } from "./view";

const LONG =
  "Capítulo II - Da contratação das operações de crédito interno e externo, das garantias e das contragarantias";

const MANUAL: OutlineEntry[] = [
  {
    title: "Capítulo I",
    page: 1,
    children: [
      { title: "Objeto", page: 1, top: 500 },
      { title: "Índice de siglas", page: 2, children: [{ title: "Quadro", page: 3 }] },
    ],
  },
  { title: LONG, page: 5, children: [{ title: "Limites", page: 6 }] },
  { title: "Anexos", children: [{ title: "Modelo", page: 12, top: 300 }] },
];

const tree = (app: ViewerApp) => app.workspace.getByRole("tree", { name: "Sumário" });
const item = (app: ViewerApp, name: string) =>
  tree(app).getByRole("treeitem", { name, exact: true });
const marked = (app: ViewerApp) => tree(app).locator("[aria-current]");

async function openOutline(app: ViewerApp, outline = MANUAL): Promise<void> {
  const bytes = textPdf("Manual", 12, { outline });
  await app.launch({ documents: [{ name: "manual.pdf", bytes }] });
  await app.page.getByRole("tab", { name: "Sumário" }).click();
  await expect(tree(app)).toBeVisible();
}

test("as setas, Home e End andam pela árvore, e abrem e fecham os níveis", async ({ app }) => {
  await openOutline(app);
  const { keyboard } = app.page;
  await app.page.getByRole("tab", { name: "Sumário" }).focus();
  // O de marcar a página e os dois da árvore vêm antes dela.
  for (let stop = 0; stop < 4; stop += 1) await keyboard.press("Tab");
  await expect(item(app, "Capítulo I"), "a árvore inteira é uma parada só").toBeFocused();

  await keyboard.press("ArrowDown");
  await keyboard.press("ArrowDown");
  await expect(item(app, "Índice de siglas")).toBeFocused();
  await expect(item(app, "Índice de siglas")).toHaveAttribute("aria-expanded", "false");
  await keyboard.press("ArrowRight");
  await expect(item(app, "Índice de siglas")).toHaveAttribute("aria-expanded", "true");
  await expect(item(app, "Quadro")).toBeVisible();
  await keyboard.press("ArrowRight");
  await expect(item(app, "Quadro"), "aberto, a seta entra nele").toBeFocused();
  await keyboard.press("ArrowLeft");
  await expect(item(app, "Índice de siglas"), "a seta sobe ao pai").toBeFocused();
  await keyboard.press("ArrowLeft");
  await expect(item(app, "Quadro")).toHaveCount(0);

  await keyboard.press("End");
  await expect(item(app, "Modelo")).toBeFocused();
  await keyboard.press("Home");
  await expect(item(app, "Capítulo I")).toBeFocused();
  await expect(pageField(app), "andar no sumário não sai da página").toHaveValue("1");
});

test("digitar o começo do título acha o item, com espaço e sem acento", async ({ app }) => {
  await openOutline(app);
  await item(app, "Capítulo I").focus();
  await app.page.keyboard.type("indice de");
  await expect(item(app, "Índice de siglas")).toBeFocused();
  await expect(pageField(app)).toHaveValue("1");
});

test("a árvore diz o nível, a posição e o que está aberto", async ({ app }) => {
  await openOutline(app);
  const index = item(app, "Índice de siglas");
  await expect(index).toHaveAttribute("aria-level", "2");
  await expect(index).toHaveAttribute("aria-posinset", "2");
  await expect(index).toHaveAttribute("aria-setsize", "2");
  await expect(item(app, "Objeto"), "sem subitens, não abre").not.toHaveAttribute("aria-expanded");
});

test("Enter e o clique vão à seção; a seta e o título sem destino só abrem", async ({ app }) => {
  await openOutline(app);
  await item(app, "Limites").press("Enter");
  await expect(pageField(app)).toHaveValue("6");
  await item(app, "Capítulo I").click();
  await expect(pageField(app)).toHaveValue("1");
  await expect(area(app), "quem clicou segue lendo").toBeFocused();

  await item(app, "Índice de siglas").locator(".outline-toggle").click();
  await expect(item(app, "Quadro")).toBeVisible();
  await item(app, "Anexos").click();
  await expect(item(app, "Modelo")).toHaveCount(0);
  await expect(pageField(app)).toHaveValue("1");
});

test("expandir e recolher tudo", async ({ app }) => {
  await openOutline(app);
  await app.page.getByRole("button", { name: "Expandir tudo" }).click();
  await expect(tree(app).getByRole("treeitem")).toHaveCount(8);
  await item(app, "Quadro").focus();
  await app.page.getByRole("button", { name: "Recolher tudo" }).click();
  await expect(tree(app).getByRole("treeitem")).toHaveCount(3);
  await app.page.keyboard.press("Tab");
  await expect(item(app, "Capítulo I"), "o Tab entra no que ficou à vista").toBeFocused();
});

test("a seção em leitura fica marcada, também com o nível dela fechado", async ({ app }) => {
  await openOutline(app);
  await expect(marked(app)).toHaveText("Capítulo I");
  await area(app).evaluate((element) => element.scrollBy(0, 400));
  await expect(marked(app), "pelo ponto da página, e não só por ela").toHaveText("Objeto");
  await goToPage(app, 3);
  await expect(marked(app), "o nível que a esconde responde por ela").toHaveText(
    "Índice de siglas",
  );
  await item(app, "Índice de siglas").locator(".outline-toggle").click();
  await expect(marked(app)).toHaveText("Quadro");
  await goToPage(app, 8);
  await expect(marked(app)).toHaveText("Limites");
});

test("a última seção fica marcada, embora não chegue ao alto da tela", async ({ app }) => {
  await openOutline(app);
  await item(app, "Modelo").click();
  await expect(pageField(app)).toHaveValue("12");
  await settle(app);
  await expect(marked(app)).toHaveText("Modelo");
  await goToPage(app, 6);
  await expect(marked(app), "sair de lá volta a seguir a leitura").toHaveText("Limites");
});

test("de uma página por vez, a seção escolhida perde a marca quando a página dela sai", async ({
  app,
}) => {
  await openOutline(app);
  await chooseView(app, "Uma página por vez");
  await item(app, "Objeto").click();
  await expect(marked(app)).toHaveText("Objeto");
  await settle(app);
  await goToPage(app, 6);
  await expect(marked(app)).toHaveText("Limites");
});

test("num sumário longo, a seção em leitura vem à vista", async ({ app }) => {
  const chapters = Array.from({ length: 120 }, (_, index) => ({
    title: `Artigo ${index + 1}`,
    page: Math.floor(index / 10) + 1,
    top: 800 - (index % 10) * 60,
  }));
  await openOutline(app, chapters);
  await expect(item(app, "Artigo 111")).not.toBeInViewport();
  await goToPage(app, 12);
  await expect(marked(app)).toBeInViewport();
  await expect(marked(app)).toHaveText(/^Artigo 11\d$/);
});

test("o título longo quebra em linhas, sem passar da barra", async ({ app }) => {
  await openOutline(app);
  const [box, bar] = await Promise.all([
    item(app, LONG).boundingBox(),
    app.workspace.locator(".sidebar-root").boundingBox(),
  ]);
  expect(box?.height).toBeGreaterThan(50);
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThan((bar?.x ?? 0) + (bar?.width ?? 0));
  const overflow = await tree(app).evaluate((node) => node.scrollWidth - node.clientWidth);
  expect(overflow, "sem rolagem para o lado").toBe(0);
});

test("o documento que pede o sumário abre nele, e o que não tem um diz isso", async ({ app }) => {
  const asks = { pageMode: "UseOutlines" };
  await app.launch({
    documents: [
      { name: "sem.pdf", bytes: textPdf("Sem", 2, asks) },
      { name: "com.pdf", bytes: textPdf("Com", 12, { ...asks, outline: MANUAL }) },
    ],
  });
  await expect(tree(app)).toBeVisible();
  await app.tab("sem.pdf").click();
  await expect(app.workspace.getByRole("listbox", { name: "Páginas" })).toBeVisible();
  await app.workspace.getByRole("tab", { name: "Sumário" }).click();
  await expect(app.workspace.getByText("Este PDF não tem sumário.")).toBeVisible();
});

test("o item que é um comando age, e o que não dá para seguir diz por quê", async ({ app }) => {
  await openOutline(app, [
    { title: "Fim", action: "/S /Named /N /LastPage" },
    { title: "Sumido", action: "/S /GoTo /D (nao-existe)" },
    { title: "Vizinho", action: "/S /GoToR /F (outro.pdf) /D [0 /Fit]" },
    { title: "Solto" },
  ]);
  const toast = (text: string) => app.page.locator(".toast", { hasText: text });
  await item(app, "Fim").click();
  await expect(pageField(app)).toHaveValue("12");
  await item(app, "Sumido").click();
  await expect(toast("não existe no documento")).toBeVisible();
  await item(app, "Vizinho").click();
  await expect(toast("leva a outro arquivo")).toBeVisible();
  await item(app, "Solto").press("Enter");
  await expect(toast("não leva a nenhum lugar")).toBeVisible();
  await expect(pageField(app)).toHaveValue("12");
});
