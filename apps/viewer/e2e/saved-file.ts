// O que o webview mandou gravar, relido por outro leitor que não o app.

import { getDocument, type PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";

import { expect, type ViewerApp } from "./app";

/** O arquivo que o webview mandou criar, aberto de novo. */
export async function savedFile(
  app: ViewerApp,
  password?: string,
): Promise<{ headers: unknown; pdf: PDFDocumentProxy }> {
  await expect.poll(() => app.calls("save_new_file")).toHaveLength(1);
  const [call] = await app.calls("save_new_file");
  const data = new Uint8Array(Buffer.from(call?.body ?? "", "base64"));
  const pdf = await getDocument({ data, ...(password ? { password } : {}) }).promise;
  return { headers: call?.headers, pdf };
}

/** A primeira linha de cada página. */
export async function firstLines(pdf: PDFDocumentProxy): Promise<string[]> {
  const lines: string[] = [];
  for (let number = 1; number <= pdf.numPages; number += 1) {
    const { items } = await (await pdf.getPage(number)).getTextContent();
    const first = items[0];
    lines.push(first && "str" in first ? first.str : "");
  }
  return lines;
}

/** Os valores do formulário que o arquivo guarda. */
export async function formValues(
  bytes: Buffer,
  password?: string,
): Promise<Record<string, unknown>> {
  const task = getDocument({
    data: new Uint8Array(bytes),
    ...(password === undefined ? {} : { password }),
  });
  const fields = await (await task.promise).getFieldObjects();
  await task.destroy();
  return Object.fromEntries(
    [...(fields ?? [])].map(([name, [first]]) => [
      name,
      (first as { value?: unknown } | undefined)?.value,
    ]),
  );
}
