import type { Signature } from "../src/ipc";
import { expect, test, type ViewerApp } from "./app";
import { guide, input, line, money, savedFields } from "./calculated-form";
import { buildPdf, type FieldScripts, type FormField } from "./pdf";
import { goToPage, pageAt } from "./view";

const open = (app: ViewerApp, bytes = guide()) =>
  app.launch({ documents: [{ name: "guia.pdf", bytes }] });
const notice = (app: ViewerApp) =>
  app.workspace.getByRole("region", { name: "Cálculos do formulário" });
const toast = (app: ViewerApp, text: string) => app.page.locator(".toast", { hasText: text });
/** Quantos documentos têm o motor dos cálculos ligado. */
const engines = (app: ViewerApp): number =>
  app.page.workers().filter((worker) => worker.url().includes("form-engine")).length;

async function type(app: ViewerApp, name: string, text: string): Promise<void> {
  await input(app, name).fill(text);
  await input(app, name).press("Tab");
}

async function sent(app: ViewerApp, command: string, count = 1): Promise<Buffer> {
  await expect.poll(async () => (await app.calls(command)).length).toBe(count);
  return Buffer.from((await app.calls(command)).at(-1)?.body ?? "", "base64");
}

test("os totais se refazem na ordem do documento, com número brasileiro, e vão no arquivo salvo", async ({
  app,
}) => {
  await open(app);
  await type(app, "quantidade", "1.000");
  await type(app, "preco", "1.234,56");
  await expect(input(app, "preco")).toHaveValue("R$ 1.234,56");
  await expect(input(app, "subtotal")).toHaveValue("R$ 1.234.560,00");
  await expect(input(app, "total"), "o campo só de leitura aparece com o valor novo").toBeVisible();
  await expect(input(app, "total")).toHaveValue("R$ 1.234.560,00");
  await type(app, "desconto", "12,5%");
  await expect(input(app, "desconto")).toHaveValue("12,50%");
  await expect(input(app, "total")).toHaveValue("R$ 1.080.240,00");
  await input(app, "frete").check();
  await expect(input(app, "total")).toHaveValue("R$ 1.080.250,00");
  await expect(input(app, "quantidade"), "sem formato, fica como se escreveu").toHaveValue("1.000");
  await type(app, "data", "5/3/26");
  await expect(input(app, "data")).toHaveValue("05/03/2026");
  await expect(notice(app)).toBeHidden();

  await app.page.keyboard.press("Control+s");
  const bytes = await sent(app, "save_document");
  expect(await savedFields(bytes)).toMatchObject({
    quantidade: { value: "1.000", drawn: "1.000" },
    preco: { value: "1234.56", drawn: "R$ 1.234,56" },
    desconto: { value: "0.125", drawn: "12,50%" },
    total: { value: "1080250", drawn: "R$ 1.080.250,00" },
    data: { value: "5/3/26", drawn: "05/03/2026" },
  });

  // Reaberto, está tudo lá, e os cálculos seguem do ponto em que estavam.
  await open(app, bytes);
  await expect(input(app, "preco")).toHaveValue("R$ 1.234,56");
  await expect(input(app, "frete")).toBeChecked();
  expect(engines(app)).toBe(0);
  await type(app, "quantidade", "2");
  await expect(input(app, "total")).toHaveValue("R$ 2.170,48");
});

test("abrir, clicar e sair de um campo não roda o código nem altera o documento", async ({
  app,
}) => {
  const bytes = guide({
    scripts: ['getField("quantidade").value = "9"; function frete() { return 0; }'],
  });
  await open(app, bytes);
  await input(app, "preco").click();
  await input(app, "data").click();
  await app.page.waitForTimeout(300);
  expect(engines(app)).toBe(0);
  await expect(app.tab("guia.pdf")).toHaveAccessibleName("guia.pdf");
  // O que o código faz ao abrir também não muda campo depois, quando os cálculos começam.
  await type(app, "preco", "5");
  await expect(input(app, "total")).toHaveValue("R$ 0,00");
  await expect(input(app, "quantidade")).toHaveValue("");
});

test("o documento sem código não liga o motor", async ({ app }) => {
  await open(app, buildPdf({ pages: [{ lines: ["Ficha"], fields: [line("nome", 0)] }] }));
  await type(app, "nome", "Ana");
  await app.page.waitForTimeout(300);
  expect(engines(app)).toBe(0);
});

test("um valor recusado volta ao anterior, com o motivo, e a conta não muda", async ({ app }) => {
  await open(app);
  await type(app, "quantidade", "2");
  await type(app, "preco", "10");
  await expect(input(app, "total")).toHaveValue("R$ 20,00");
  await type(app, "preco", "12a");
  await expect(toast(app, "Este campo só aceita números. O valor anterior voltou.")).toBeVisible();
  await expect(input(app, "preco")).toHaveValue("R$ 10,00");
  await type(app, "desconto", "80%");
  await expect(toast(app, "Este campo aceita valores de 0% a 50%.")).toBeVisible();
  await expect(input(app, "desconto")).toHaveValue("");
  await type(app, "data", "31/02/2026");
  await expect(toast(app, "no formato dd/mm/aaaa")).toBeVisible();
  await expect(input(app, "data")).toHaveValue("");
  await expect(input(app, "total")).toHaveValue("R$ 20,00");

  await app.page.keyboard.press("Control+s");
  expect(await savedFields(await sent(app, "save_document"))).toMatchObject({
    preco: { value: "10", drawn: "R$ 10,00" },
    total: { value: "20", drawn: "R$ 20,00" },
  });
});

test("recusado o único valor escrito, o documento volta a não ter o que salvar", async ({
  app,
}) => {
  await open(app);
  await type(app, "data", "amanhã");
  await expect(toast(app, "no formato dd/mm/aaaa")).toBeVisible();
  await expect(app.tab("guia.pdf")).toHaveAccessibleName("guia.pdf");
});

test("salvar, salvar uma cópia e extrair sem sair do campo levam o total novo", async ({ app }) => {
  await open(app);
  await type(app, "quantidade", "3");
  await input(app, "preco").fill("10");
  await app.page.keyboard.press("Control+s");
  expect((await savedFields(await sent(app, "save_document"))).total).toEqual({
    value: "30",
    drawn: "R$ 30,00",
  });
  await expect(input(app, "preco"), "o foco fica onde a pessoa está").toBeFocused();

  await input(app, "preco").fill("20");
  await app.page.keyboard.press("Control+Shift+s");
  expect((await savedFields(await sent(app, "save_edited_copy"))).total?.value).toBe("60");

  await input(app, "preco").fill("30");
  await app.page.keyboard.press("Control+Shift+e");
  const dialog = app.page.getByRole("dialog", { name: "Extrair páginas" });
  await dialog.getByRole("button", { name: "Extrair" }).click();
  expect((await savedFields(await sent(app, "save_new_file"))).total?.value).toBe("90");
});

test("o total de uma página ainda não desenhada aparece quando se chega a ela", async ({ app }) => {
  await open(app, guide({}, { totalPage: 12 }));
  await type(app, "quantidade", "2");
  await type(app, "preco", "4,50");
  await expect(input(app, "subtotal")).toHaveValue("R$ 9,00");
  await goToPage(app, 12);
  await expect(input(app, "total")).toHaveValue("R$ 9,00");
  // E, redesenhada a primeira, o que se escreveu nela continua lá.
  await goToPage(app, 1);
  await expect(input(app, "preco")).toHaveValue("R$ 4,50");
});

test("o botão de limpar refaz os totais", async ({ app }) => {
  await open(app);
  await type(app, "quantidade", "2");
  await type(app, "preco", "10");
  await input(app, "frete").check();
  await expect(input(app, "total")).toHaveValue("R$ 30,00");
  await pageAt(app, 1).locator(".pushButton a").click();
  await expect(input(app, "total")).toHaveValue("R$ 0,00");
  await expect(input(app, "frete")).not.toBeChecked();
  await expect(input(app, "preco")).toHaveValue("");
  await app.page.keyboard.press("Control+s");
  expect(await savedFields(await sent(app, "save_document"))).toMatchObject({
    preco: { value: "", drawn: "" },
    total: { value: "0", drawn: "R$ 0,00" },
  });
});

/** Um campo de entrada e um total com o código `calculate`. */
const sheet = (calculate: string, scripts: FieldScripts = {}) =>
  buildPdf({
    pages: [
      {
        lines: ["Ficha"],
        fields: [
          line("a", 0),
          line("b", 1),
          line("x", 2, { value: "7", scripts: { ...scripts, calculate } }),
        ],
      },
    ],
    calculationOrder: ["x"],
  });

test("o código que não termina é interrompido, e o app e as outras abas seguem", async ({
  app,
}) => {
  await app.launch({
    documents: [
      { name: "guia.pdf", bytes: guide() },
      { name: "presa.pdf", bytes: sheet("while (true) {}") },
    ],
  });
  await app.tab("presa.pdf").click();
  await type(app, "a", "5");
  await app.tab("guia.pdf").click();
  await type(app, "quantidade", "2");
  await type(app, "preco", "10");
  await expect(input(app, "total")).toHaveValue("R$ 20,00");

  await app.tab("presa.pdf").click();
  await expect(notice(app)).toContainText("foram interrompidos. Confira os totais", {
    timeout: 15_000,
  });
  await expect.poll(() => engines(app), "o da outra aba continua").toBe(1);
  await expect(input(app, "a")).toHaveValue("5");
  await type(app, "b", "6");
  await app.page.keyboard.press("Control+s");
  expect(await savedFields(await sent(app, "save_document"))).toMatchObject({
    a: { value: "5" },
    b: { value: "6" },
    x: { value: "7" },
  });
});

test("um valor que não é número deixa o total em branco, com aviso, e não um total errado", async ({
  app,
}) => {
  await open(app, sheet('AFSimple_Calculate("SUM", new Array("a", "b"));', money));
  await type(app, "a", "1.234,56");
  await type(app, "b", "10");
  await expect(input(app, "x")).toHaveValue("R$ 1.244,56");
  await expect(notice(app)).toBeHidden();
  await type(app, "b", "10 kg");
  await expect(input(app, "x")).toHaveValue("");
  await expect(notice(app)).toContainText("Parte dos cálculos deste formulário não funcionou.");
  await notice(app).getByRole("button", { name: "Ocultar aviso" }).click();
  await expect(notice(app)).toBeHidden();
});

test("a escolha numa lista entra na conta e vai no arquivo", async ({ app }) => {
  const plan: FormField = {
    kind: "choice",
    name: "plano",
    rect: { x: 60, y: 700, width: 200, height: 24 },
    options: ["10", "25"],
    value: "10",
  };
  const calculate = 'event.value = Number(getField("plano").value) * 2;';
  const total = line("total", 1, { value: "20", scripts: { calculate } });
  await open(
    app,
    buildPdf({
      pages: [{ lines: ["Ficha"], fields: [plan, total] }],
      calculationOrder: ["total"],
    }),
  );
  await input(app, "plano").selectOption("25");
  await expect(input(app, "total")).toHaveValue("50");
  await app.page.keyboard.press("Control+s");
  const saved = await savedFields(await sent(app, "save_document"));
  expect(saved.total?.value).toBe("50");
  expect([saved.plano?.value].flat()).toEqual(["25"]);
});

test("o código que trata ele mesmo a vírgula recebe o que a pessoa escreveu", async ({ app }) => {
  const read = (name: string) =>
    `Number(String(getField("${name}").value).replace(/\\./g, "").replace(",", "."))`;
  await open(app, sheet(`event.value = ${read("a")} + ${read("b")};`, money));
  await type(app, "a", "1.234,56");
  await type(app, "b", "0,44");
  await expect(input(app, "x")).toHaveValue("R$ 1.235,00");
});

const signature: Signature = {
  kind: "signature",
  signer: "Ana Lima",
  signedAt: null,
  reason: null,
  location: null,
  coverage: "whole_document",
};

test("no documento assinado os cálculos não correm, e a pessoa é avisada", async ({ app }) => {
  await app.launch({ documents: [{ name: "guia.pdf", bytes: guide(), signatures: [signature] }] });
  await type(app, "quantidade", "2");
  await expect(notice(app)).toContainText("o Violeta não os faz num documento assinado");
  expect(engines(app)).toBe(0);
  await expect(input(app, "quantidade")).toHaveValue("2");
});

test("desligados nas Configurações, os cálculos não correm, e o aviso diz isso", async ({
  app,
}) => {
  await open(app);
  const setCalculation = async (on: boolean): Promise<void> => {
    await app.page.keyboard.press("Control+,");
    const dialog = app.page.getByRole("dialog", { name: "Configurações" });
    await dialog.getByLabel("Fazer os cálculos do formulário").setChecked(on);
    await dialog.getByRole("button", { name: "Fechar" }).last().click();
  };
  await setCalculation(false);
  await type(app, "quantidade", "2");
  await type(app, "preco", "10");
  await expect(notice(app)).toContainText("desligados nas Configurações. Confira os totais");
  expect(engines(app)).toBe(0);
  await setCalculation(true);
  await type(app, "quantidade", "3");
  await expect(input(app, "total")).toHaveValue("R$ 30,00");
  await expect(notice(app)).toBeHidden();
});

test("duas guias do mesmo modelo calculam cada uma a sua", async ({ app }) => {
  await app.launch({
    documents: [
      { name: "ana.pdf", bytes: guide() },
      { name: "bento.pdf", bytes: guide() },
    ],
  });
  for (const [name, price] of [
    ["ana.pdf", "10"],
    ["bento.pdf", "20"],
  ] as const) {
    await app.tab(name).click();
    await type(app, "quantidade", "2");
    await type(app, "preco", price);
  }
  await expect(input(app, "total")).toHaveValue("R$ 40,00");
  await app.tab("ana.pdf").click();
  await expect(input(app, "total")).toHaveValue("R$ 20,00");
});

test("reaberto, o número tem o formato do campo também no PDF que manda refazer o desenho", async ({
  app,
}) => {
  const fields = [
    line("preco", 0, { value: "1234.5", scripts: money }),
    line("total", 1, { value: "-80", readOnly: true, scripts: money }),
  ];
  await open(app, buildPdf({ pages: [{ lines: ["Guia"], fields }] }));
  await expect(input(app, "preco")).toHaveValue("R$ 1.234,50");
  await expect(input(app, "total")).toHaveValue("-R$ 80,00");
  await input(app, "preco").click();
  await input(app, "preco").press("Tab");
  await expect(app.tab("guia.pdf")).toHaveAccessibleName("guia.pdf");
});
