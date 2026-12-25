// Um formulário que calcula, como os de guia e requerimento: quantidade, preço e desconto entram,
// o subtotal e o total saem, com o número e a data escritos à brasileira.

import type { Locator } from "@playwright/test";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

import { expect, type ViewerApp } from "./app";
import { buildPdf, type FieldScripts, type FormField, type PdfSpec } from "./pdf";

const MONEY = '2, 2, 0, 0, "R$ ", true';
export const money: FieldScripts = {
  keystroke: `AFNumber_Keystroke(${MONEY});`,
  format: `AFNumber_Format(${MONEY});`,
};
/** O formato comum que não mostra o zero. */
export const BLANK_ZERO = `if (event.value == 0) event.value = ""; else AFNumber_Format(${MONEY});`;
const percent: FieldScripts = {
  keystroke: "AFPercent_Keystroke(2, 2);",
  format: "AFPercent_Format(2, 2);",
  validate: "AFRange_Validate(true, 0, true, 0.5);",
};
const date: FieldScripts = {
  keystroke: 'AFDate_KeystrokeEx("dd/mm/yyyy");',
  format: 'AFDate_FormatEx("dd/mm/yyyy");',
};

/** Um campo de texto na linha `row` da página. */
export function line(
  name: string,
  row: number,
  extra: Omit<FormField & { kind: "text" }, "kind" | "name" | "rect"> = {},
): FormField {
  const rect = { x: 60, y: 700 - row * 40, width: 200, height: 24 };
  return { kind: "text", name, rect, ...extra };
}

/** A guia: o total fica na página `totalPage`, e só ele é de leitura. */
export function guide(extra: Partial<PdfSpec> = {}, { totalPage = 1 } = {}): Buffer {
  const total = line("total", 4, {
    readOnly: true,
    value: "0",
    drawn: "R$ 0,00",
    scripts: {
      ...money,
      calculate:
        'event.value = getField("subtotal").value * (1 - getField("desconto").value) + frete();',
    },
  });
  const entries: FormField[] = [
    line("quantidade", 0),
    line("preco", 1, { scripts: money }),
    line("desconto", 2, { scripts: percent }),
    line("subtotal", 3, {
      scripts: { ...money, calculate: 'AFSimple_Calculate("PRD", "quantidade, preco");' },
    }),
    line("data", 5, { scripts: date }),
    {
      kind: "check",
      name: "frete",
      rect: { x: 60, y: 440, width: 20, height: 20 },
      exportValue: "10",
    },
    { kind: "reset", name: "limpar", rect: { x: 60, y: 400, width: 80, height: 24 } },
  ];
  const blank = Array.from({ length: Math.max(0, totalPage - 2) }, () => ({ lines: ["Verso"] }));
  return buildPdf({
    pages:
      totalPage === 1
        ? [{ lines: ["Guia"], fields: [...entries, total] }]
        : [{ lines: ["Guia"], fields: entries }, ...blank, { lines: ["Total"], fields: [total] }],
    scripts: ['function frete() { return Number(getField("frete").value) || 0; }'],
    calculationOrder: ["subtotal", "total"],
    needAppearances: false,
    ...extra,
  });
}

/** Um campo do documento da aba ativa. */
export function input(app: ViewerApp, name: string): Locator {
  return app.workspace.locator(`[name="${name}"]`);
}

/** A faixa que avisa que os totais podem não estar certos. */
export const notice = (app: ViewerApp): Locator =>
  app.workspace.getByRole("region", { name: "Cálculos do formulário" });

/** Escreve num campo e sai dele. */
export async function type(app: ViewerApp, name: string, text: string): Promise<void> {
  await input(app, name).fill(text);
  await input(app, name).press("Tab");
}

/** O arquivo que o webview mandou gravar na chamada `count` do comando. */
export async function sent(app: ViewerApp, command: string, count = 1): Promise<Buffer> {
  await expect.poll(async () => (await app.calls(command)).length).toBe(count);
  return Buffer.from((await app.calls(command)).at(-1)?.body ?? "", "base64");
}

/** O valor de cada campo no arquivo e o texto que ele desenha, lidos por outro leitor. */
export async function savedFields(
  bytes: Buffer,
): Promise<Record<string, { value: unknown; drawn: string }>> {
  const task = getDocument({ data: new Uint8Array(bytes) });
  const pdf = await task.promise;
  const fields: Record<string, { value: unknown; drawn: string }> = {};
  for (let page = 1; page <= pdf.numPages; page += 1) {
    const annotations = (await (await pdf.getPage(page)).getAnnotations()) as Array<{
      fieldName?: string;
      fieldValue?: unknown;
      textContent?: string[];
    }>;
    for (const { fieldName, fieldValue, textContent } of annotations) {
      if (fieldName === undefined) continue;
      fields[fieldName] = { value: fieldValue, drawn: (textContent ?? []).join("") };
    }
  }
  await task.destroy();
  return fields;
}
