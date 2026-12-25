// O valor que o código do formulário deixa num campo: o mesmo na tela, na página redesenhada, no
// arquivo e no documento reaberto. O papel está em `print.spec.ts`.

import { expect, test, type ViewerApp } from "./app";
import { BLANK_ZERO, input, line, notice, savedFields, sent, type } from "./calculated-form";
import { buildPdf, type FormField, type PdfSpec } from "./pdf";
import { goToPage, pageAt } from "./view";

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

/** Leva a primeira página a ser desenhada de novo, do que ficou guardado. */
async function redraw(app: ViewerApp): Promise<void> {
  // O pdf.js guarda as últimas páginas desenhadas: a primeira só sai depois de várias outras.
  for (let page = 2; page <= LAST_PAGE; page += 1) {
    await goToPage(app, page);
    await expect(pageAt(app, page).locator("canvas").first()).toBeVisible();
  }
  await expect(pageAt(app, 1).locator("input, select")).toHaveCount(0);
  await goToPage(app, 1);
  await expect(pageAt(app, 1).locator("input, select").first()).toBeVisible();
}

async function saved(app: ViewerApp) {
  await app.page.keyboard.press("Control+s");
  const bytes = await sent(app, "save_document");
  return { bytes, fields: await savedFields(bytes) };
}

const NOT_ALL = "Parte dos cálculos deste formulário não funcionou.";

test.describe("o formato que não mostra nada", () => {
  const blankZero = (total: Partial<FormField & { kind: "text" }> = {}) =>
    sheet([
      line("a", 0),
      line("total", 1, {
        scripts: { calculate: 'event.value = getField("a").value;', format: BLANK_ZERO },
        ...total,
      }),
    ]);

  test("fica em branco na tela, na página redesenhada, no arquivo e ao reabrir", async ({
    app,
  }) => {
    await open(app, blankZero());
    await type(app, "a", "5");
    await expect(input(app, "total")).toHaveValue("R$ 5,00");
    await type(app, "a", "0");
    await expect(input(app, "total")).toHaveValue("");
    await redraw(app);
    await expect(input(app, "total")).toHaveValue("");
    const { bytes, fields } = await saved(app);
    expect(fields.total).toEqual({ value: "0", drawn: "" });

    await open(app, bytes);
    await expect(input(app, "a")).toHaveValue("0");
    await expect(input(app, "total")).toHaveValue("");
    // O valor continua lá, para as contas.
    await type(app, "a", "7");
    await expect(input(app, "total")).toHaveValue("R$ 7,00");
  });

  test("o valor que volta ao do arquivo leva junto o desenho do formato", async ({ app }) => {
    await open(app, blankZero({ value: "0", drawn: "0" }));
    await type(app, "a", "5");
    await expect(input(app, "total")).toHaveValue("R$ 5,00");
    await type(app, "a", "0");
    await expect(input(app, "total")).toHaveValue("");
    const { fields } = await saved(app);
    expect(fields.total).toEqual({ value: "0", drawn: "" });
  });

  test("o valor que outro programa pôs sem desenhar continua a aparecer", async ({ app }) => {
    const format = 'AFNumber_Format(2, 2, 0, 0, "R$ ", true);';
    await open(app, sheet([line("total", 0, { value: "7", drawn: "", scripts: { format } })]));
    await expect(input(app, "total")).toHaveValue("7");
  });
});

test.describe("o limite do campo", () => {
  const limited = (code: string, extra: Partial<FormField & { kind: "text" }>) =>
    sheet([line("a", 0), line("total", 1, { scripts: { calculate: code }, ...extra })]);

  for (const [what, extra] of [
    ["de texto", {}],
    ["de casas", { cells: true }],
  ] as const) {
    test(`o texto calculado para no limite do campo ${what}`, async ({ app }) => {
      await open(app, limited('event.value = "ABCDEFGH";', { maxLength: 5, ...extra }));
      await type(app, "a", "1");
      await expect(input(app, "total")).toHaveValue("ABCDE");
      await expect(notice(app), "o que se perdeu se diz").toContainText(NOT_ALL);
      await redraw(app);
      await expect(input(app, "total")).toHaveValue("ABCDE");
      const { fields } = await saved(app);
      expect(fields.total?.value).toBe("ABCDE");
      expect(fields.total?.drawn.replaceAll(/\s/g, "")).toBe("ABCDE");
    });
  }

  test("numa linha só não entra quebra de linha; em várias, entra", async ({ app }) => {
    const code = 'event.value = "rua\\nda\\r\\naurora";';
    await open(app, limited(code, { maxLength: 11 }));
    await type(app, "a", "1");
    await expect(input(app, "total")).toHaveValue("ruadaaurora");
    await expect(notice(app), "nenhuma letra se perdeu").toBeHidden();
    expect((await saved(app)).fields.total).toEqual({ value: "ruadaaurora", drawn: "ruadaaurora" });

    await open(app, limited('event.value = "rua\\nda aurora";', { multiline: true }));
    await type(app, "a", "1");
    await expect(input(app, "total")).toHaveValue("rua\nda aurora");
  });

  test("o número com formato fica inteiro, e nas casas só vai o que cabe", async ({ app }) => {
    const scripts = {
      calculate: 'event.value = Number(getField("a").value) / 3;',
      format: 'AFNumber_Format(2, 2, 0, 0, "", true);',
    };
    await open(
      app,
      sheet(
        [
          line("a", 0),
          line("total", 1, { maxLength: 5, scripts }),
          line("casas", 2, { maxLength: 5, cells: true, scripts }),
        ],
        { calculationOrder: ["total", "casas"] },
      ),
    );
    await type(app, "a", "1");
    await expect(input(app, "total")).toHaveValue("0,33");
    await expect(input(app, "casas")).toHaveValue("0,33");
    await expect(notice(app)).toBeHidden();
    await type(app, "a", "3000");
    await expect(input(app, "total")).toHaveValue("1.000,00");
    await expect(input(app, "casas")).toHaveValue("1.000");
    await expect(notice(app)).toContainText(NOT_ALL);
    const { fields } = await saved(app);
    expect(fields.total).toEqual({ value: "1000", drawn: "1.000,00" });
    expect(fields.casas?.value).toBe("1000");
    expect(fields.casas?.drawn.replaceAll(/\s/g, "")).toBe("1.000");
  });
});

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
