// O que os testes do visualizador medem e acionam no documento aberto.

import { expect, type Locator } from "@playwright/test";

import type { ViewerApp } from "./app";

/** A área em que o documento da aba ativa rola. */
export function area(app: ViewerApp): Locator {
  return app.workspace.locator(".viewer-container");
}

export function pageAt(app: ViewerApp, page: number): Locator {
  return app.workspace.locator(`.page[data-page-number="${page}"]`);
}

/** Escolhe um item do menu que o botão `name` abre. */
async function chooseIn(app: ViewerApp, name: string, label: string): Promise<void> {
  await app.page.getByRole("button", { name, exact: true }).click();
  await app.page.getByRole("menu").getByText(label, { exact: true }).click();
}

/** Escolhe um item do menu de zoom da barra. */
export const chooseZoom = (app: ViewerApp, label: string): Promise<void> =>
  chooseIn(app, "Níveis de zoom", label);

/** Escolhe um modo de rolagem ou de páginas, ou gira, em "Modo de página". */
export const chooseView = (app: ViewerApp, label: string): Promise<void> =>
  chooseIn(app, "Modo de página", label);

/** Escolhe o tema ou a leitura noturna em "Aparência". */
export const chooseAppearance = (app: ViewerApp, label: string): Promise<void> =>
  chooseIn(app, "Aparência", label);

/** Escolhe um item de "Mais opções". */
export const chooseMore = (app: ViewerApp, label: string): Promise<void> =>
  chooseIn(app, "Mais opções", label);

export async function pageWidth(app: ViewerApp, page = 1): Promise<number> {
  return pageAt(app, page).evaluate((element) => element.getBoundingClientRect().width);
}

/**
 * Quanto a página ajustada à largura sobra ou falta para a área: perto de zero quando o zoom
 * acompanhou. Os 40 px são a folga que o pdf.js reserva para a barra de rolagem.
 */
export async function widthMismatch(app: ViewerApp, page = 1): Promise<number> {
  const available = await area(app).evaluate((element) => element.clientWidth - 40);
  return Math.abs((await pageWidth(app, page)) - available);
}

export async function expectFittedWidth(app: ViewerApp, page = 1): Promise<void> {
  await expect.poll(() => widthMismatch(app, page), "a página acompanha a área").toBeLessThan(2);
}

/** Espera a rolagem e o zoom assentarem, na aba ativa ou em `within`. */
export async function settle(app: ViewerApp, within = area(app)): Promise<void> {
  const read = (): Promise<string> =>
    within.evaluate(
      (element) => `${element.scrollLeft} ${element.scrollTop} ${element.scrollHeight}`,
    );
  let before = "";
  await expect
    .poll(async () => {
      const now = await read();
      const same = now === before;
      before = now;
      return same;
    })
    .toBe(true);
}

/** A página que ocupa o alto da área de leitura, a da aba ativa ou `within`, e a fração dela que
 * já passou. */
export async function readingPoint(
  app: ViewerApp,
  within = area(app),
): Promise<{ page: number; down: number }> {
  return within.evaluate((element) => {
    const top = element.getBoundingClientRect().top;
    for (const page of element.querySelectorAll<HTMLElement>(".page")) {
      const box = page.getBoundingClientRect();
      if (box.bottom <= top) continue;
      return { page: Number(page.dataset.pageNumber), down: (top - box.top) / box.height };
    }
    return { page: 0, down: 0 };
  });
}

/** O número da página na barra. */
export function pageField(app: ViewerApp): Locator {
  return app.page.getByRole("textbox", { name: "Página atual" });
}

/** O zoom na barra. */
export function zoomField(app: ViewerApp): Locator {
  return app.page.getByRole("textbox", { name: "Zoom" });
}

export async function goToPage(app: ViewerApp, page: number | string): Promise<void> {
  await pageField(app).fill(String(page));
  await pageField(app).press("Enter");
}
