// Os gestos e as medidas que os testes de anotação repetem.

import type { Locator } from "@playwright/test";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

import { expect, type ViewerApp } from "./app";
import { pageAt } from "./view";

/** Uma anotação do arquivo, como outro leitor a lê. */
export interface SavedAnnotation {
  page: number;
  subtype: string;
  contents: string;
  author: string;
  color: number[] | null;
  rect: number[];
  rotation: number;
  quadPoints: number[] | null;
  /** Se ela traz a aparência pronta, que é o que os outros leitores desenham. */
  hasAppearance: boolean;
}

export const bar = (app: ViewerApp): Locator =>
  app.workspace.getByRole("toolbar", { name: "Anotar" });

export const tool = (app: ViewerApp, name: string): Locator =>
  bar(app).getByRole("button", { name, exact: true });

/** Escolhe uma ferramenta e espera ela valer na página. */
export async function pickTool(app: ViewerApp, name: string): Promise<void> {
  await tool(app, name).click();
  await expect(bar(app)).toHaveAttribute("aria-busy", "false");
}

/** As anotações que estão na página, criadas agora ou carregadas do arquivo. */
export const editors = (app: ViewerApp, kind: "highlight" | "freeText" | "ink" | "stamp") =>
  app.workspace.locator(`.annotationEditorLayer .${kind}Editor`);

export const unsavedMark = (app: ViewerApp, name: string): Locator =>
  app.tab(name).getByRole("img", { name: "Alterações não salvas" });

/** Seleciona a linha inteira em que `text` está, com o mouse. */
export async function selectLine(app: ViewerApp, text: string): Promise<void> {
  await app.workspace
    .locator(".textLayer")
    .getByText(text, { exact: true })
    .click({ clickCount: 3 });
}

/** Risca a página com o mouse, de um ponto a outro. */
export async function drag(
  app: ViewerApp,
  page: number,
  from: [number, number],
  to: [number, number],
): Promise<void> {
  const box = await pageAt(app, page).boundingBox();
  const { x, y } = box ?? { x: 0, y: 0 };
  const { mouse } = app.page;
  await mouse.move(x + from[0], y + from[1]);
  await mouse.down();
  await mouse.move(x + (from[0] + to[0]) / 2, y + (from[1] + to[1]) / 2, { steps: 4 });
  await mouse.move(x + to[0], y + to[1], { steps: 4 });
  await mouse.up();
}

export async function sentBytes(app: ViewerApp, command: string): Promise<Buffer> {
  const last = (await app.calls(command)).at(-1);
  return Buffer.from(last?.body ?? "", "base64");
}

/** Salva com o teclado e devolve o que foi mandado gravar. */
export async function save(app: ViewerApp): Promise<Buffer> {
  const before = (await app.calls("save_document")).length;
  await app.page.keyboard.press("Control+s");
  await expect.poll(async () => (await app.calls("save_document")).length).toBe(before + 1);
  return sentBytes(app, "save_document");
}

/** As anotações do arquivo, relidas por outro leitor que não o app; links e campos ficam fora. */
export async function annotationsIn(bytes: Buffer): Promise<SavedAnnotation[]> {
  const task = getDocument({ data: new Uint8Array(bytes) });
  const pdf = await task.promise;
  const found: SavedAnnotation[] = [];
  for (let page = 1; page <= pdf.numPages; page += 1) {
    for (const data of await (await pdf.getPage(page)).getAnnotations()) {
      if (["Link", "Widget", "Popup"].includes(data.subtype)) continue;
      found.push({
        page,
        subtype: data.subtype,
        contents: data.contentsObj?.str ?? "",
        author: data.titleObj?.str ?? "",
        color: data.color ? [...data.color] : null,
        rect: data.rect,
        rotation: data.rotation ?? 0,
        quadPoints: data.quadPoints ? [...data.quadPoints] : null,
        hasAppearance: data.hasAppearance,
      });
    }
  }
  await task.destroy();
  return found;
}
