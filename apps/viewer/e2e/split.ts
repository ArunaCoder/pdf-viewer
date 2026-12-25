// Os gestos e as medidas que os testes da tela dividida repetem.

import type { Locator } from "@playwright/test";

import { expect, type ViewerApp } from "./app";

/** A área de trabalho do documento que está ao lado do em uso. */
export const beside = (app: ViewerApp): Locator => app.page.locator(".workspace.beside");

/** Os lados da tela, da esquerda para a direita. */
export const sides = (app: ViewerApp): Locator =>
  app.page.locator(".stage > .workspace:is(.active, .beside)");

/** O lado em que o documento `name` está, em uso ou não. */
export const side = (app: ViewerApp, name: string): Locator =>
  app.page.locator(`.workspace[aria-label^="${name}, "]`);

/** A área em que o documento `name` rola. */
export const reading = (app: ViewerApp, name: string): Locator =>
  side(app, name).locator(".viewer-container");

export const divider = (app: ViewerApp): Locator =>
  app.page.getByRole("separator", { name: "Divisão entre os documentos" });

/** O documento em uso e o do lado, pelos nomes. */
export async function expectSides(app: ViewerApp, inUse: string, other: string): Promise<void> {
  await expect(app.workspace).toHaveAttribute("aria-label", `${inUse}, em uso`);
  await expect(beside(app)).toHaveAttribute("aria-label", `${other}, ao lado`);
  await expect(app.page.locator(".tab.active .tab-name")).toHaveText(inUse);
}

/** Divide a tela entre os dois documentos abertos e espera os dois aparecerem. */
export async function divide(app: ViewerApp): Promise<void> {
  await app.page.keyboard.press("Control+Shift+d");
  await expect(beside(app).locator(".page canvas").first()).toBeVisible();
  await expect(app.workspace.locator(".page canvas").first()).toBeVisible();
}

/** Onde o elemento está na tela. */
export async function boxOf(
  target: Locator,
): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = await target.boundingBox();
  if (!box) throw new Error("o elemento não está na tela");
  return box;
}
