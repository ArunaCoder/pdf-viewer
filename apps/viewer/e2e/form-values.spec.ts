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

/** O que se lê na lista fechada. */
const chosen = (app: ViewerApp, name: string): Promise<string> =>
  input(app, name).evaluate((list) =>
    list instanceof HTMLSelectElement ? (list.selectedOptions[0]?.text ?? "") : "?",
  );

const NOT_ALL = "Parte dos cálculos deste formulário não funcionou.";

type List = FormField & { kind: "choice" };

const plan = (extra: Partial<List> = {}): List => ({
  kind: "choice",
  name: "plano",
  rect: { x: 60, y: 660, width: 200, height: 24 },
  options: ["10", "25"],
  value: "10",
  ...extra,
});

/** Uma entrada, a lista, e um total com o código `calculate`. */
const withList = (list: Partial<List>, calculate: string, extra: Partial<PdfSpec> = {}): Buffer =>
  sheet([line("a", 0), plan(list), line("total", 2, { scripts: { calculate } })], extra);

const USE = 'event.value = Number(getField("plano").value) * 2;';

test.describe("listas de opções", () => {
  test("a opção que o arquivo não tem não se escolhe, nem na tela nem no arquivo", async ({
    app,
  }) => {
    const swap = 'const list = getField("plano"); list.setItems(["50", "60"]); list.value = "60";';
    await open(app, withList({}, `${swap} ${USE}`));
    await type(app, "a", "1");
    await expect(notice(app)).toContainText(NOT_ALL);
    await expect(input(app, "total"), "a conta é com a opção que se vê").toHaveValue("20");
    expect(await chosen(app, "plano")).toBe("10");
    const { fields } = await saved(app);
    expect([fields.plano?.value].flat()).toEqual(["10"]);
    // E o que a pessoa escolhe entre as que vê continua a valer.
    await input(app, "plano").selectOption("25");
    await expect(input(app, "total")).toHaveValue("50");
    expect(await chosen(app, "plano")).toBe("25");
  });

  for (const [what, code] of [
    ["acrescentar", 'getField("plano").insertItemAt("50");'],
    ["tirar", 'getField("plano").deleteItemAt(0);'],
    ["esvaziar", 'getField("plano").clearItems();'],
    ["trocar", 'getField("plano").setItems(["10", "50"]);'],
  ] as const) {
    test(`${what} opções acende o aviso mesmo sem valor novo, também ao carregar`, async ({
      app,
    }) => {
      await open(app, withList({}, USE, { scripts: [code] }));
      await type(app, "a", "1");
      await expect(notice(app)).toContainText(NOT_ALL);
      await expect(input(app, "total")).toHaveValue("20");
    });
  }

  test("pôr na lista as opções que ela já tem não é troca", async ({ app }) => {
    const scripts = ['getField("plano").setItems([["10", "10"], "25"]);'];
    await open(app, withList({}, USE, { scripts }));
    await type(app, "a", "1");
    await expect(input(app, "total")).toHaveValue("20");
    await expect(notice(app)).toBeHidden();
  });

  test("a opção que existe se escolhe pelo valor, pelo número e pela posição", async ({ app }) => {
    const code = `const list = getField("plano");
      const kind = getField("a").value;
      if (kind === "valor") list.value = "25";
      if (kind === "numero") list.value = 25;
      if (kind === "posicao") list.currentValueIndices = 1;
      if (kind === "nenhuma") list.value = "";`;
    await open(app, withList({}, `${code} ${USE}`));
    for (const kind of ["valor", "numero", "posicao"]) {
      await input(app, "plano").selectOption("10");
      await expect(input(app, "total")).toHaveValue("20");
      await type(app, "a", kind);
      await expect(input(app, "total")).toHaveValue("50");
      expect(await chosen(app, "plano")).toBe("25");
      await type(app, "a", "");
    }
    await type(app, "a", "nenhuma");
    await expect(input(app, "total")).toHaveValue("0");
    expect(await chosen(app, "plano"), "sem escolha, a lista fica em branco").toBe("");
    await redraw(app);
    expect((await chosen(app, "plano")).trim()).toBe("");
    const { fields } = await saved(app);
    expect([fields.plano?.value].flat().join("")).toBe("");
    await expect(notice(app)).toBeHidden();
  });

  test("a lista que não é múltipla fica com uma opção só", async ({ app }) => {
    const code =
      'const list = getField("plano"); list.multipleSelection = true; list.value = ["10", "25"];';
    await open(app, withList({ list: true }, `${code} event.value = "x";`));
    await type(app, "a", "1");
    await expect(input(app, "total")).toHaveValue("x");
    await expect(notice(app)).toContainText(NOT_ALL);
    const { fields } = await saved(app);
    expect([fields.plano?.value].flat()).toEqual(["10"]);
  });

  test("a lista múltipla recebe várias, na ordem do arquivo", async ({ app }) => {
    const code = 'getField("plano").value = ["40", "10"]; event.value = "x";';
    const list = { list: true, multiple: true, options: ["10", "25", "40"], value: "25" };
    await open(app, withList(list, code));
    await type(app, "a", "1");
    await expect(input(app, "plano")).toHaveValues(["10", "40"]);
    await expect(notice(app)).toBeHidden();
    const { fields } = await saved(app);
    expect(fields.plano?.value).toEqual(["10", "40"]);
  });

  test("a lista múltipla que já vem com várias escolhidas entra inteira na conta", async ({
    app,
  }) => {
    const code =
      'event.value = [].concat(getField("plano").value).reduce((sum, one) => sum + Number(one), 0);';
    const list = { list: true, multiple: true, options: ["10", "25", "40"], value: ["10", "40"] };
    await open(app, withList(list, code));
    await type(app, "a", "1");
    await expect(input(app, "total")).toHaveValue("50");
    await expect(input(app, "plano")).toHaveValues(["10", "40"]);
    await expect(notice(app)).toBeHidden();
  });

  test("na lista em que se escreve, vale o que não é opção", async ({ app }) => {
    const code = 'if (getField("a").value === 2) getField("plano").value = "33";';
    await open(app, withList({ editable: true, value: "15" }, `${code} ${USE}`));
    await expect.poll(() => chosen(app, "plano"), "o que veio no arquivo se vê").toBe("15");
    await type(app, "a", "1");
    await expect(input(app, "total")).toHaveValue("30");
    await type(app, "a", "2");
    await expect(input(app, "total")).toHaveValue("66");
    expect(await chosen(app, "plano")).toBe("33");
    await expect(notice(app)).toBeHidden();
    await redraw(app);
    expect(await chosen(app, "plano")).toBe("33");
    const { fields } = await saved(app);
    expect(fields.plano?.value).toEqual(["33"]);
  });

  test("a opção escolhida é a mesma na página redesenhada, também se outra cabe nela", async ({
    app,
  }) => {
    await open(app, withList({ options: ["100", "10", "1"], value: "10" }, USE));
    await input(app, "plano").selectOption("100");
    await expect(input(app, "total")).toHaveValue("200");
    await redraw(app);
    expect(await chosen(app, "plano")).toBe("100");
  });

  test("o botão de limpar deixa a lista como o arquivo a guarda, e a conta sabe", async ({
    app,
  }) => {
    const rect = { x: 60, y: 400, width: 80, height: 24 };
    const fields = [
      plan({ name: "sem", value: "25" }),
      plan({ rect: { x: 60, y: 620, width: 200, height: 24 }, value: "25", initial: "10" }),
      line("total", 3, {
        scripts: {
          calculate:
            'event.value = Number(getField("sem").value) + Number(getField("plano").value);',
        },
      }),
      { kind: "reset" as const, name: "limpar", rect },
    ];
    await open(app, sheet(fields));
    await pageAt(app, 1).locator(".pushButton a").click();
    await expect(input(app, "total")).toHaveValue("10");
    expect(await chosen(app, "sem"), "sem opção inicial, fica em branco").toBe("");
    expect(await chosen(app, "plano")).toBe("10");
    const saving = await saved(app);
    expect([saving.fields.sem?.value].flat().join("")).toBe("");
    expect([saving.fields.plano?.value].flat()).toEqual(["10"]);
  });
});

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
