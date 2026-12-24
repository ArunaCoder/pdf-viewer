import type { Locator } from "@playwright/test";

import { expect, test, type ViewerApp } from "./app";
import { BLANK, type FormValues, requestForm, savedValues } from "./forms";
import { buildPdf } from "./pdf";
import { goToPage, pageAt } from "./view";

const ANA: FormValues = { nome: "Ana de Tal", aceito: true, sexo: "F", estado: "MG" };
const BENTO: FormValues = { nome: "Bento Dias", aceito: false, sexo: "M", estado: "SP" };

const field = (app: ViewerApp, page: number, name: string): Locator =>
  pageAt(app, page).locator(`[name="${name}"]`);
/** Os botões de opção da declaração: M e F, nessa ordem. */
const gender = (app: ViewerApp, value: "M" | "F", page = 2): Locator =>
  field(app, page, "sexo").nth(value === "M" ? 0 : 1);

async function fillIn(app: ViewerApp, values: FormValues): Promise<void> {
  await field(app, 1, "nome").fill(values.nome);
  await field(app, 1, "aceito").setChecked(values.aceito);
  if (values.sexo) await gender(app, values.sexo).check();
  await field(app, 1, "estado").selectOption(values.estado);
}

/** O que a aba ativa mostra, com o nome e o aceite iguais nas duas páginas. */
async function expectShown(app: ViewerApp, values: FormValues): Promise<void> {
  for (const page of [1, 2]) {
    await expect(field(app, page, "nome")).toHaveValue(values.nome);
    await expect(field(app, page, "aceito")).toBeChecked({ checked: values.aceito });
  }
  await expect(gender(app, "M")).toBeChecked({ checked: values.sexo === "M" });
  await expect(gender(app, "F")).toBeChecked({ checked: values.sexo === "F" });
  await expect(field(app, 1, "estado")).toHaveValue(values.estado);
}

async function save(app: ViewerApp): Promise<FormValues> {
  const before = (await app.calls("save_document")).length;
  await app.page.keyboard.press("Control+s");
  await expect.poll(async () => (await app.calls("save_document")).length).toBe(before + 1);
  const call = (await app.calls("save_document")).at(-1);
  return savedValues(Buffer.from(call?.body ?? "", "base64"));
}

async function open(app: ViewerApp, one: Partial<FormValues>, other: Partial<FormValues>) {
  await app.launch({
    documents: [
      { name: "ana.pdf", bytes: requestForm(one) },
      { name: "bento.pdf", bytes: requestForm(other), later: true },
    ],
  });
  await expect(field(app, 2, "nome")).toBeAttached();
  await app.deliver("bento.pdf");
  await app.waitForPage();
  await expect(field(app, 2, "nome")).toBeAttached();
}

test("dois formulários do mesmo modelo não se misturam, na tela nem no arquivo", async ({
  app,
}) => {
  await open(app, {}, {});
  await app.tab("ana.pdf").click();
  await fillIn(app, ANA);
  await expectShown(app, ANA);
  await app.tab("bento.pdf").click();
  await expectShown(app, BLANK);
  await fillIn(app, BENTO);
  await expectShown(app, BENTO);

  await app.tab("ana.pdf").click();
  await expectShown(app, ANA);
  expect(await save(app)).toEqual(ANA);
  // E na outra direção, com o primeiro mexido por último.
  await field(app, 2, "nome").fill("Ana Maria");
  await field(app, 2, "aceito").uncheck();
  await expectShown(app, { ...ANA, nome: "Ana Maria", aceito: false });
  await app.tab("bento.pdf").click();
  await expectShown(app, BENTO);
  expect(await save(app)).toEqual(BENTO);
});

test("abrir um segundo formulário já preenchido não mexe no primeiro", async ({ app }) => {
  await open(app, ANA, BENTO);
  await expectShown(app, BENTO);
  await app.tab("ana.pdf").click();
  await expectShown(app, ANA);
});

test("o botão de limpar do formulário limpa só o documento dele", async ({ app }) => {
  await open(app, {}, {});
  await fillIn(app, BENTO);
  await app.tab("ana.pdf").click();
  await fillIn(app, ANA);
  await app.tab("bento.pdf").click();
  await pageAt(app, 1).locator(".pushButton a").click();
  await expectShown(app, BLANK);
  await app.tab("ana.pdf").click();
  await expectShown(app, ANA);
  await pageAt(app, 1).locator(".pushButton a").click();
  await expectShown(app, BLANK);
});

test("com os dois documentos à vista, cada gesto vale só para o seu", async ({ app }) => {
  await open(app, {}, {});
  const sides = await app.page.locator(".workspace").all();
  for (const side of sides) {
    await side.evaluate((element) => {
      element.style.display = "grid";
    });
  }
  const [ana, bento] = sides.map((side) => ({
    names: side.locator('[name="nome"]'),
    boxes: side.locator('[name="aceito"]'),
  }));
  if (!ana || !bento) throw new Error("faltam documentos");
  for (const letters of ["A", "An", "Ana"]) {
    await ana.names.first().fill(letters);
    await bento.names.last().fill(letters.toLowerCase());
  }
  await ana.boxes.last().dispatchEvent("click");
  for (const [side, name, checked] of [
    [ana, "Ana", true],
    [bento, "ana", false],
  ] as const) {
    for (const index of [0, 1]) {
      await expect(side.names.nth(index)).toHaveValue(name);
      await expect(side.boxes.nth(index)).toBeChecked({ checked });
    }
  }
});

test("Enter no único campo do formulário não recarrega o app", async ({ app }) => {
  const rect = { x: 60, y: 600, width: 300, height: 24 };
  const bytes = buildPdf({
    pages: [{ lines: ["Ficha"], fields: [{ kind: "text", name: "nome", rect }] }],
  });
  await app.launch({ documents: [{ name: "ficha.pdf", bytes }] });
  await field(app, 1, "nome").fill("Ana");
  await field(app, 1, "nome").press("Enter");
  await app.page.waitForTimeout(300);
  await expect(field(app, 1, "nome")).toHaveValue("Ana");
  expect(await app.calls("start_session")).toHaveLength(1);
});
