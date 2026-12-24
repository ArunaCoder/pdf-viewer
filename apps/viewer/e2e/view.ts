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

/** Escolhe um item do menu de zoom da barra. */
export async function chooseZoom(app: ViewerApp, label: string): Promise<void> {
  await app.page.getByRole("button", { name: "Zoom", exact: true }).click();
  await app.page.getByRole("menu").getByText(label, { exact: true }).click();
}

/** Escolhe um modo de rolagem ou de páginas em "Mais opções". */
export async function chooseView(app: ViewerApp, label: string): Promise<void> {
  await app.page.getByRole("button", { name: "Mais opções" }).click();
  await app.page.getByRole("menu").getByText(label, { exact: true }).click();
}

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

/** Espera a rolagem e o zoom assentarem. */
export async function settle(app: ViewerApp): Promise<void> {
  const read = (): Promise<string> =>
    area(app).evaluate(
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

/** A página que ocupa o alto da área de leitura e a fração dela que já passou. */
export async function readingPoint(app: ViewerApp): Promise<{ page: number; down: number }> {
  return area(app).evaluate((element) => {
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

export async function goToPage(app: ViewerApp, page: number | string): Promise<void> {
  await pageField(app).fill(String(page));
  await pageField(app).press("Enter");
}
