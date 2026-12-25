// O valor que o código do formulário deixa num campo: o mesmo na tela, na página redesenhada, no
// arquivo e no documento reaberto. O papel está em `print.spec.ts`.

import { expect, test, type ViewerApp } from "./app";
import { input, line, notice, type } from "./calculated-form";
import { buildPdf, type FormField, type PdfSpec } from "./pdf";

const LAST_PAGE = 15;

/** Uma ficha de várias páginas, com os campos na primeira e a conta de `total` na ordem. */
function sheet(fields: FormField[], extra: Partial<PdfSpec> = {}): Buffer {
  const blank = Array.from({ length: LAST_PAGE - 1 }, () => ({ lines: ["Verso"] }));
  return buildPdf({
    pages: [{ lines: ["Ficha"], fields }, ...blank],
    calculationOrder: ["total"],
    needAppearances: false,
    ...extra,
  });
}

const open = (app: ViewerApp, bytes: Buffer) =>
  app.launch({ documents: [{ name: "ficha.pdf", bytes }] });

const NOT_ALL = "Parte dos cálculos deste formulário não funcionou.";

for (const [what, code] of [
  ["um erro", "naoExiste();"],
  ["a falta de memória", "const all = []; while (true) all.push(new Array(100000).fill(1));"],
] as const) {
  test(`${what} no código do documento, ao carregar, se diz na primeira conta`, async ({ app }) => {
    const calculate = 'event.value = getField("a").value * (1 + (this.taxa || 0));';
    const scripts = [`${code} this.taxa = 0.1;`];
    const total = line("total", 1, { scripts: { calculate } });
    await open(app, sheet([line("a", 0), total], { scripts }));
    await expect(notice(app)).toBeHidden();
    await type(app, "a", "100");
    await expect(input(app, "total")).toHaveValue("100");
    await expect(notice(app)).toContainText(NOT_ALL);
  });
}
