import { describe, expect, it } from "vitest";

import {
  changeEvents,
  chosen,
  engineText,
  type FieldObject,
  type FormField,
  type FormPlan,
  formPlan,
  hasEffect,
  presented,
  refusal,
} from "./form-fields";

const REAIS = '2, 2, 0, 0, "R$ ", true';
const MONEY = {
  Keystroke: `AFNumber_Keystroke(${REAIS});`,
  Format: `AFNumber_Format(${REAIS});`,
};

function text(name: string, value = "", actions: Record<string, string> = {}): FieldObject {
  const scripts = new Map(Object.entries(actions).map(([on, code]) => [on, [code]]));
  return { id: `${name}1`, type: "text", value, actions: scripts };
}

function plan(
  objects: Record<string, FieldObject | FieldObject[]>,
  order: string[] = [],
  scripts: Record<string, string> = {},
): FormPlan {
  return formPlan(
    new Map(Object.entries(objects).map(([name, own]) => [name, [own].flat()])),
    order,
    new Map(Object.entries(scripts).map(([name, code]) => [name, [code]])),
    1,
  );
}

function field(from: FormPlan, name: string): FormField {
  const found = from.fields.find((one) => one.name === name);
  if (!found) throw new Error(`falta o campo ${name}`);
  return found;
}

describe("o valor que o arquivo guarda", () => {
  it.each([
    ["1234.56", MONEY, "1234.56"],
    // O leitor que não calcula guarda o que a pessoa escreveu.
    ["1.234,56", MONEY, "1234.56"],
    ["R$ 1.234,56", MONEY, "1234.56"],
    ["1.234", MONEY, "1234"],
    ["1.2340", MONEY, "1.234"],
    ["1.234", { ...MONEY, Calculate: "event.value = 1;" }, "1.234"],
    ["12 kg", MONEY, "12 kg"],
    ["1.234,56", {}, "1234.56"],
    ["Rua A, 12", {}, "Rua A, 12"],
    ["12/05/2026", {}, "12/05/2026"],
    ["007", {}, "007"],
  ])("%s", (value, actions, expected) => {
    expect(field(plan({ a: text("a", value, actions) }), "a").fileValue).toBe(expected);
  });
});

describe("o que a pessoa escreve", () => {
  const percent = { Keystroke: "AFPercent_Keystroke(2, 2);", Format: "AFPercent_Format(2, 2);" };

  it.each([
    ["1.234,56", MONEY, "1234.56"],
    ["1.234", MONEY, "1234"],
    ["12,5%", percent, "0.125"],
    ["0,125", percent, "0.125"],
    ["12a", MONEY, "12a"],
    ["1.234,56", {}, "1234.56"],
    ["03.123.456/0001-99", {}, "03.123.456/0001-99"],
    ["(81) 3333-4444", {}, "(81) 3333-4444"],
  ])("%s chega ao motor como número só quando é um", (typed, actions, expected) => {
    const form = plan({ a: text("a", "", actions) });
    expect(engineText(form, field(form, "a"), typed)).toBe(expected);
  });

  it("vai como foi escrito ao código que troca ou corta texto", () => {
    const code = 'event.value = Number(getField("a").value.replace(",", "."));';
    const form = plan({ a: text("a"), b: text("b", "", { Calculate: code }) }, ["b1"]);
    expect(engineText(form, field(form, "a"), "1,5")).toBe("1,5");
  });

  it("num formulário de ponto decimal, a vírgula separa milhares", () => {
    const Format = 'AFNumber_Format(2, 0, 0, 0, "$", true);';
    const form = plan({ a: text("a"), b: text("b", "", { Format }) });
    expect(engineText(form, field(form, "a"), "1,234")).toBe("1234");
  });
});

describe("o que o campo mostra e guarda", () => {
  it("o número com formato vai com o texto dele, e nunca com cara de milhar", () => {
    const form = plan({ a: text("a", "", MONEY) });
    const show = (value: number, formatted: string) =>
      presented(form, field(form, "a"), value, formatted);
    expect(show(1234.5, "R$ 1.234,50")).toMatchObject({
      stored: "1234.5",
      formatted: "R$ 1.234,50",
    });
    expect(show(1.234, "R$ 1,23")).toMatchObject({ stored: "1.2340", formatted: "R$ 1,23" });
    expect(show(0.125, "R$ 0,13")).toMatchObject({ stored: "0.125", formatted: "R$ 0,13" });
  });

  it("o número sem formato sai com vírgula, como se escreve", () => {
    const form = plan({ a: text("a") });
    expect(presented(form, field(form, "a"), 0.1 + 0.2, null)).toMatchObject({
      stored: "0,3",
      formatted: null,
    });
    expect(presented(form, field(form, "a"), null, null)).toMatchObject({
      stored: "",
      formatted: null,
    });
  });

  it.each([
    [{ charLimit: 5 }, "ABCDEFG", null, { stored: "ABCDE", formatted: null, whole: false }],
    [{ charLimit: 7 }, "ABCDEFG", null, { stored: "ABCDEFG", formatted: null, whole: true }],
    [{ charLimit: 0 }, "ABCDEFG", null, { stored: "ABCDEFG", formatted: null, whole: true }],
    [{}, "a\r\nb\nc", null, { stored: "abc", formatted: null, whole: true }],
    [{ charLimit: 3 }, "a\nb\nc", null, { stored: "abc", formatted: null, whole: true }],
    [{ multiline: true }, "a\nb", null, { stored: "a\nb", formatted: null, whole: true }],
    // O texto do formato fala do valor inteiro: cortado o valor, ele não serve.
    [{ charLimit: 5 }, "ABCDEFG", "abc-defg", { stored: "ABCDE", formatted: null, whole: false }],
    [
      { charLimit: 5 },
      "12345",
      "12.345-0",
      { stored: "12345", formatted: "12.345-0", whole: true },
    ],
    [
      { charLimit: 4 },
      12345.5,
      "12.345,50",
      { stored: "12345.5", formatted: "12.345,50", whole: true },
    ],
    [
      { charLimit: 6, comb: true },
      12345.5,
      "12.345,50",
      { stored: "12345.5", formatted: "12.345", whole: false },
    ],
    [{}, 0, "", { stored: "0", formatted: "", whole: true }],
  ] as const)("%j com %j e o formato %j", (room, value, formatted, expected) => {
    const form = plan({ a: { ...text("a"), ...room } });
    expect(presented(form, field(form, "a"), value, formatted)).toEqual(expected);
  });
});

describe("o que uma lista pode ter escolhido", () => {
  const list = (extra: Partial<FieldObject> = {}): FormField => {
    const items = ["PE", "MG", "SP"].map((exportValue) => ({ exportValue }));
    const object = { id: "l1", type: "combobox", value: "PE", items, ...extra };
    return field(plan({ l: object }), "l");
  };

  it.each([
    [{}, "MG", ["MG"]],
    [{}, ["MG"], ["MG"]],
    [{}, "", []],
    [{}, "RJ", null],
    [{}, ["PE", "MG"], null],
    [{ multipleSelection: true }, ["SP", "PE"], ["PE", "SP"]],
    [{ multipleSelection: true }, [], []],
    [{ multipleSelection: true }, ["PE", "RJ"], null],
    [{ acceptsText: true }, "RJ", ["RJ"]],
    [{ acceptsText: true }, ["RJ", "ES"], null],
    [{ items: [{ exportValue: "" }, { exportValue: "PE" }] }, "", [""]],
  ])("%j com %j", (extra, value, expected) => {
    expect(chosen(list(extra), value)).toEqual(expected);
  });
});

describe("o plano dos cálculos", () => {
  const Calculate = "event.value = 1;";

  it("diz se há cálculo, e se algum ficou fora da ordem do documento", () => {
    const fields = { a: text("a"), b: text("b", "", { Calculate }) };
    expect(plan({ a: text("a") })).toMatchObject({ calculates: false, skipsSome: false });
    expect(plan(fields, ["b1"])).toMatchObject({ calculates: true, skipsSome: false });
    expect(plan(fields)).toMatchObject({ calculates: true, skipsSome: true });
  });

  it("mudar um campo só tem consequência se há cálculo ou regra nele", () => {
    const plain = plan({ a: text("a"), b: text("b", "", MONEY) });
    expect(hasEffect(plain, field(plain, "a"))).toBe(false);
    expect(hasEffect(plain, field(plain, "b"))).toBe(true);
    const calculating = plan({ a: text("a"), b: text("b", "", { Calculate }) }, ["b1"]);
    expect(hasEffect(calculating, field(calculating, "a"))).toBe(true);
  });

  it("não leva ao motor o que o documento faz ao abrir, salvar, imprimir ou no mouse", () => {
    const { start } = plan(
      { a: text("a", "", { ...MONEY, "Mouse Up": "x();", Focus: "y();" }) },
      [],
      {
        OpenAction: "abrir();",
        WillSave: "salvar();",
        WillPrint: "imprimir();",
        funcoes: "function f() {}",
      },
    );
    expect([...start.scripts.keys()]).toEqual(["document:funcoes"]);
    const [object] = (start.objects.get("a") ?? []) as FieldObject[];
    expect([...(object?.actions?.keys() ?? [])]).toEqual(["Keystroke", "Format"]);
  });

  it("separa a conferência da data do formato, que o pdf.js entrega juntos", () => {
    const check = 'AFDate_KeystrokeEx("dd/mm/yyyy");';
    const format = 'AFDate_FormatEx("dd/mm/yyyy");';
    const date: FieldObject = {
      id: "d1",
      type: "text",
      value: "",
      actions: new Map([["Format", [format, check]]]),
    };
    const { scripts } = field(plan({ d: date }), "d");
    expect(scripts).toEqual(
      new Map([
        ["Format", [format]],
        ["Keystroke", [check]],
      ]),
    );
  });
});

it("o código grande demais para se examinar pode tratar texto", () => {
  const Calculate = "event.value = 1;";
  const read = (code: string) =>
    plan({ a: text("a", "", { Calculate }) }, ["a1"], { f: code }).readsText;
  expect(read("function f() {}")).toBe(false);
  expect(read('function f(t) { return t.replace(",", "."); }')).toBe(true);
  expect(read(" ".repeat(2_000_001))).toBe(true);
});

describe("os avisos ao motor", () => {
  it("o campo que confere vírgula recebe vírgula", () => {
    const form = plan({ a: text("a", "", MONEY), b: text("b") });
    expect(changeEvents(field(form, "a"), "a1", "1234.56")).toEqual([
      { id: "a1", name: "Keystroke", value: "1234,56", willCommit: true },
    ]);
    expect(changeEvents(field(form, "b"), "b1", "1234.56")).toEqual([
      { id: "b1", name: "Keystroke", value: "1234.56", willCommit: true },
    ]);
  });
});

describe("o motivo da recusa", () => {
  const reason = (actions: Record<string, string>, typed: string): string =>
    refusal(field(plan({ a: text("a", "", actions) }), "a"), typed);
  const range = (args: string) => ({ ...MONEY, Validate: `AFRange_Validate(${args});` });

  it.each([
    [MONEY, "12a", "Este campo só aceita números."],
    [
      { Keystroke: 'AFDate_KeystrokeEx("dd/mm/yyyy");' },
      "31/02/2026",
      "Este campo pede uma data ou hora que exista, no formato dd/mm/aaaa.",
    ],
    [
      { Keystroke: 'AFSpecial_KeystrokeEx("99999-999");' },
      "1",
      "Este campo pede o formato 99999-999.",
    ],
    [range("true, 0, true, 1000.5"), "-1", "Este campo aceita valores de 0 a 1.000,5."],
    [range("true, 1, false, 0"), "0", "Este campo aceita valores a partir de 1."],
    [range("false, 0, true, 9"), "10", "Este campo aceita valores até 9."],
    [range('false, "", true, 9'), "10", "Este campo aceita valores até 9."],
    [range("false, , true, 9"), "10", "Este campo aceita valores até 9."],
    [range('true, "1", false, ""'), "0", "Este campo aceita valores a partir de 1."],
    [{ Validate: "event.rc = false;" }, "x", "Este campo não aceita esse valor."],
  ])("%j", (actions, typed, expected) => {
    expect(reason(actions, typed)).toBe(expected);
  });

  it("só se procura no começo do código do campo", () => {
    const Validate = "AFRange_Validate(true, 1, true, 9);";
    const generic = "Este campo não aceita esse valor.";
    expect(reason({ Validate }, "0")).not.toBe(generic);
    expect(reason({ Validate: " ".repeat(10_000) + Validate }, "0")).toBe(generic);
  });

  it("o tempo do exame cresce com o tamanho do código, e não com o quadrado dele", () => {
    const Validate = `AFRange_Validate(true,${" ".repeat(9900)}x`;
    const one = field(plan({ a: text("a", "", { Validate }) }), "a");
    const start = performance.now();
    for (let time = 0; time < 100; time += 1) refusal(one, "0");
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it("não repete texto que veio do PDF", () => {
    const Keystroke = 'AFDate_KeystrokeEx("Ligue para nós");';
    expect(reason({ Keystroke }, "x")).toBe("Este campo não aceita esse valor.");
  });
});
