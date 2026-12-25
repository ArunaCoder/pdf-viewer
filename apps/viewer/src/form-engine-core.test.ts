// @vitest-environment node
// Os cálculos, no interpretador de verdade e com as correções do `scripts/pdfjs-sandbox.ts`.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { fixedSandbox } from "../scripts/pdfjs-sandbox";
import {
  type EngineResult,
  type FieldValue,
  FormEngineCore,
  type SandboxModule,
} from "./form-engine-core";
import { formattedNumber } from "./form-numbers";

const pdfjs = dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
const wasm = pathToFileURL(join(pdfjs, "wasm/")).href;
let folder: string;
let sandbox: SandboxModule;

beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), "violeta-sandbox-"));
  const file = join(folder, "pdf.sandbox.mjs");
  const source = readFileSync(join(pdfjs, "build/pdf.sandbox.mjs"), "utf8");
  writeFileSync(file, fixedSandbox(source).replace(/^\/\/# sourceMappingURL=.*$/m, ""));
  sandbox = (await import(/* @vite-ignore */ pathToFileURL(file).href)) as SandboxModule;
  // O Node não busca `file:`; no app, é a origem dele que serve o interpretador.
  vi.stubGlobal("fetch", (url: string) => {
    const bytes = readFileSync(new URL(url));
    return Promise.resolve(
      new Response(bytes, { headers: { "Content-Type": "application/wasm" } }),
    );
  });
});

afterAll(() => {
  vi.unstubAllGlobals();
  rmSync(folder, { recursive: true, force: true });
});

interface Spec {
  value?: string;
  actions?: Record<string, string>;
}

/** Um formulário de campos de texto, cujo id é o próprio nome. */
async function form(fields: Record<string, Spec>, order: string[] = [], scripts: string[] = []) {
  const objects = new Map(
    Object.entries(fields).map(([name, { value = "", actions = {} }]) => [
      name,
      [
        {
          id: name,
          name,
          value,
          type: "text",
          page: 0,
          actions: new Map(Object.entries(actions).map(([event, code]) => [event, [code]])),
        },
      ],
    ]),
  );
  return FormEngineCore.start(sandbox, wasm, {
    objects,
    calculationOrder: order,
    scripts: new Map(scripts.map((code, index) => [`s${index}`, [code]])),
    pages: 1,
  });
}

type Form = Awaited<ReturnType<typeof form>>;

/** A pessoa escreve `value` no campo e sai dele. */
function commit(engine: Form, id: string, value: string): EngineResult {
  return engine.run({
    sync: [],
    events: [{ id, name: "Keystroke", value, willCommit: true }],
  });
}

function shown({ updates }: EngineResult, id: string): FieldValue | undefined {
  const update = updates.findLast((one) => one.id === id);
  return update?.formattedValue ?? update?.value;
}

const REAIS = {
  Keystroke: 'AFNumber_Keystroke(2, 2, 0, 0, "R$ ", true);',
  Format: 'AFNumber_Format(2, 2, 0, 0, "R$ ", true);',
};
const NUMBER = {
  Keystroke: 'AFNumber_Keystroke(2, 2, 0, 0, "", true);',
  Format: 'AFNumber_Format(2, 2, 0, 0, "", true);',
};
const sum = (...names: string[]): string =>
  `AFSimple_Calculate("SUM", new Array(${names.map((name) => `"${name}"`).join(", ")}));`;

describe("contas", () => {
  it("soma e formata à brasileira, na ordem de cálculo do documento", async () => {
    const engine = await form(
      {
        a: { actions: REAIS },
        b: { value: "10", actions: REAIS },
        total: { actions: { ...REAIS, Calculate: sum("subtotal", "b") } },
        subtotal: { actions: { ...REAIS, Calculate: 'event.value = getField("a").value * 2;' } },
      },
      ["subtotal", "total"],
    );
    const result = commit(engine, "a", "1234,56");
    expect(shown(result, "a")).toBe("R$ 1.234,56");
    expect(shown(result, "subtotal")).toBe("R$ 2.469,12");
    expect(shown(result, "total")).toBe("R$ 2.479,12");
    expect(result.updates.findLast(({ id }) => id === "total")?.value).toBe(2479.12);
  });

  it.each([
    ["SUM", "60,00"],
    ["PRD", "6.000,00"],
    ["AVG", "20,00"],
    ["MIN", "10,00"],
    ["MAX", "30,00"],
  ])("AFSimple_Calculate faz a conta %s", async (kind, expected) => {
    const Calculate = `AFSimple_Calculate("${kind}", "a, b, c");`;
    const engine = await form(
      {
        a: {},
        b: { value: "20" },
        c: { value: "30" },
        total: { actions: { ...NUMBER, Calculate } },
      },
      ["total"],
    );
    expect(shown(commit(engine, "a", "10"), "total")).toBe(expected);
  });

  it("um valor que não se lê deixa o total em branco, e o erro é contado", async () => {
    const fields = {
      a: {},
      b: { value: "5" },
      total: { value: "99", actions: { ...NUMBER, Calculate: sum("a", "b") } },
    };
    const result = commit(await form(fields, ["total"]), "a", "12a");
    expect(shown(result, "total")).toBe("");
    expect(result.failed).toBe(true);
    // Texto sem algarismo nenhum conta zero, como nos outros leitores.
    const words = commit(await form(fields, ["total"]), "a", "isento");
    expect(shown(words, "total")).toBe("5,00");
    expect(words.failed).toBe(false);
  });

  it("o texto com vírgula chega às contas como número", async () => {
    const engine = await form(
      { a: {}, b: { value: "10" }, total: { actions: { ...NUMBER, Calculate: sum("a", "b") } } },
      ["total"],
    );
    expect(shown(commit(engine, "a", "1.234,56"), "total")).toBe("1.244,56");
  });

  it("um código com erro é contado e não derruba os outros cálculos", async () => {
    const engine = await form(
      {
        a: {},
        ruim: { value: "7", actions: { Calculate: "naoExiste();" } },
        total: { actions: { ...NUMBER, Calculate: sum("a", "ruim") } },
      },
      ["ruim", "total"],
    );
    const result = commit(engine, "a", "3");
    expect(shown(result, "total")).toBe("10,00");
    expect(result.failed).toBe(true);
  });

  it("a conta usa as funções do documento, e só acha campo pelo nome dele", async () => {
    const engine = await form(
      {
        a: {},
        "f.subtotal": { value: "9" },
        "f.total": { value: "1" },
        x: { actions: { Calculate: 'event.value = dobro(getField("total").value);' } },
      },
      ["x"],
      ["function dobro(n) { return n * 2; }"],
    );
    expect(shown(commit(engine, "a", "3"), "x")).toBe(2);
  });

  it("o campo que o código preenche leva o formato junto", async () => {
    const engine = await form(
      {
        a: { actions: { Validate: 'getField("b").value = 1234.5;' } },
        b: { actions: REAIS },
      },
      [],
    );
    expect(shown(commit(engine, "a", "x"), "b")).toBe("R$ 1.234,50");
  });
});

describe("formatos", () => {
  const formatted = async (value: string, actions: Record<string, string>) =>
    shown(commit(await form({ a: { actions } }), "a", value), "a");

  it.each([
    ["-0,5", REAIS, "-R$ 0,50"],
    ["-0,5", NUMBER, "-0,50"],
    ["-0,001", NUMBER, "0,00"],
    ["-1234,5", { ...NUMBER, Format: 'AFNumber_Format(2, 2, 1, 0, "", true);' }, "-1.234,50"],
    ["-1234,5", { ...NUMBER, Format: 'AFNumber_Format(2, 2, 2, 0, "", true);' }, "(1.234,50)"],
    [
      "0,125",
      { Format: "AFPercent_Format(2, 2);", Keystroke: "AFPercent_Keystroke(2, 2);" },
      "12,50%",
    ],
    ["1234567.891", { Format: 'AFNumber_Format(2, 0, 0, 0, "", true);' }, "1,234,567.89"],
  ])("%s", async (value, actions, expected) => {
    expect(await formatted(value, actions)).toBe(expected);
  });

  const date = (format: string) => ({
    Keystroke: `AFDate_KeystrokeEx("${format}");`,
    Format: `AFDate_FormatEx("${format}");`,
  });

  it.each([
    ["5/3/2026", "dd/mm/yyyy", "05/03/2026"],
    ["05/03/26", "dd/mm/yyyy", "05/03/2026"],
    ["29/02/2024", "dd/mm/yyyy", "29/02/2024"],
    ["05/03/2026", "dd/mm/yy", "05/03/26"],
    ["05/03/2026", "d-mmmm-yyyy", "5-março-2026"],
    ["5-março-2026", "d-mmmm-yyyy", "5-março-2026"],
  ])("a data %s em %s", async (value, format, expected) => {
    expect(await formatted(value, date(format))).toBe(expected);
  });

  it("a data vale em qualquer mês, também nos dias em que houve horário de verão", async () => {
    for (const value of ["15/10/2017", "04/11/2018", "19/02/2017"]) {
      expect(await formatted(value, date("dd/mm/yyyy"))).toBe(value);
    }
  });
});

describe("recusas", () => {
  const refused = async (value: string, actions: Record<string, string>) => {
    const result = commit(await form({ a: { actions } }), "a", value);
    const last = result.updates.findLast(({ id }) => id === "a");
    return last?.cleared === true && last.value === "";
  };
  const range = "AFRange_Validate(true, 1, true, 100);";

  it.each([
    ["31/02/2026", { Keystroke: 'AFDate_KeystrokeEx("dd/mm/yyyy");' }],
    ["12/31/2026", { Keystroke: 'AFDate_KeystrokeEx("dd/mm/yyyy");' }],
    ["amanhã", { Keystroke: 'AFDate_KeystrokeEx("dd/mm/yyyy");' }],
    ["12a", NUMBER],
    ["101", { ...NUMBER, Validate: range }],
    ["0", { ...NUMBER, Validate: range }],
    ["123", { Keystroke: 'AFSpecial_KeystrokeEx("999.999.999-99");' }],
  ])("%s", async (value, actions) => {
    expect(await refused(value, actions)).toBe(true);
  });

  it.each([
    ["100", { ...NUMBER, Validate: range }],
    ["", { ...NUMBER, Validate: range }],
    ["123.456.789-09", { Keystroke: 'AFSpecial_KeystrokeEx("999.999.999-99");' }],
    ["12345678909", { Keystroke: 'AFSpecial_KeystrokeEx("999.999.999-99");' }],
  ])("aceita %s", async (value, actions) => {
    expect(await refused(value, actions)).toBe(false);
  });
});

describe("o que o código do documento alcança", () => {
  it("nada do navegador nem do app", async () => {
    const names = ["fetch", "XMLHttpRequest", "document", "window", "postMessage", "importScripts"];
    const engine = await form(
      {
        a: {},
        x: {
          actions: {
            Calculate: `event.value = [${names.map((name) => `typeof ${name}`).join()}].join();`,
          },
        },
      },
      ["x"],
    );
    expect(shown(commit(engine, "a", "1"), "x")).toBe(names.map(() => "undefined").join());
  });

  it("o código que escreve sem parar é interrompido", async () => {
    const code = 'for (let i = 0; i < 1e7; i += 1) getField("a").value = "";';
    const engine = await form({ a: {}, x: { actions: { Calculate: code } } }, ["x"]);
    expect(() => commit(engine, "a", "1")).toThrow();
    // São dezenas de milhares de avisos até o teto: numa máquina ocupada, vários segundos.
  }, 30_000);

  it("só o valor dos campos sai de lá", async () => {
    const code = `
      app.alert("oi"); app.launchURL("https://example.com"); this.print(); this.pageNum = 3;
      app.setTimeOut("event.value = 9", 1); getField("a").display = display.hidden;
      getField("a").setFocus(); console.println("x"); event.value = 5;`;
    const engine = await form({ a: {}, x: { actions: { Calculate: code } } }, ["x"]);
    const { updates } = commit(engine, "a", "1");
    expect(updates.map(({ id, value }) => [id, value])).toEqual([
      ["x", 5],
      ["a", "1"],
    ]);
  });

  it("os valores acertados antes da conta entram nela", async () => {
    const engine = await form(
      { a: {}, b: { value: "1" }, x: { actions: { Calculate: sum("a", "b") } } },
      ["x"],
      ['getField("b").value = "50";'],
    );
    expect(engine.opened.updates.map(({ id, value }) => [id, value])).toEqual([["b", "50"]]);
    expect(
      shown(
        engine.run({
          sync: [
            ["b", "7"],
            ["a", "2"],
          ],
          events: [],
        }),
        "x",
      ),
    ).toBe(9);
  });
});

describe("listas de opções", () => {
  /** Uma lista com PE, MG e SP, o campo `a`, que ao mudar roda `code`, e `x`, que lê a lista. */
  async function list(code: string, extra: object = {}, scripts: string[] = []) {
    const items = [
      { exportValue: "PE", displayValue: "Pernambuco" },
      { exportValue: "MG", displayValue: "Minas" },
      { exportValue: "SP", displayValue: "São Paulo" },
    ];
    const actions = (on: string, one: string) => new Map([[on, [one]]]);
    const uf = { id: "uf", name: "uf", type: "combobox", value: "PE", page: 0, items, ...extra };
    const input = { id: "a", name: "a", type: "text", value: "", page: 0 };
    const read = 'event.value = String(getField("uf").value);';
    return FormEngineCore.start(sandbox, wasm, {
      objects: new Map<string, object[]>([
        ["uf", [uf]],
        ["a", [{ ...input, actions: actions("Validate", code) }]],
        ["x", [{ ...input, id: "x", name: "x", actions: actions("Calculate", read) }]],
      ]),
      calculationOrder: ["x"],
      scripts: new Map(scripts.map((one, index) => [`s${index}`, [one]])),
      pages: 1,
    });
  }
  const UF = 'getField("uf")';

  it.each([
    [`${UF}.setItems(["RJ", "ES"]); ${UF}.value = "RJ";`],
    [`${UF}.insertItemAt("Rio", "RJ"); ${UF}.value = "RJ";`],
    [`${UF}.deleteItemAt(0);`],
    [`${UF}.clearItems();`],
    [`${UF}.value = "RJ";`],
    [`${UF}.value = ["PE", "MG"];`],
    [`${UF}.currentValueIndices = 3;`],
  ])("%s não muda a lista, e é contado", async (code) => {
    const result = commit(await list(code), "a", "1");
    expect(result.failed).toBe(true);
    expect(shown(result, "x"), "a conta é com o que está na tela").toBe("PE");
  });

  it.each([
    [`${UF}.value = "SP";`, "SP"],
    [`${UF}.currentValueIndices = 2;`, "SP"],
    [`${UF}.value = "";`, ""],
    [`${UF}.setItems([["Pernambuco", "PE"], ["Minas", "MG"], ["São Paulo", "SP"]]);`, "PE"],
    [`${UF}.insertItemAt("Minas");`, "PE"],
  ])("%s vale", async (code, expected) => {
    const result = commit(await list(code), "a", "1");
    expect(result.failed).toBe(false);
    expect(shown(result, "x")).toBe(expected);
  });

  it("vale o que já veio no arquivo, e o que se escreve na que aceita texto", async () => {
    const other = `${UF}.value = "RJ";`;
    const kept = commit(await list(other, { value: "BA" }), "a", "1");
    expect([shown(kept, "x"), kept.failed]).toEqual(["BA", true]);
    const written = commit(await list(other, { value: "BA", acceptsText: true }), "a", "1");
    expect([shown(written, "x"), written.failed]).toEqual(["RJ", false]);
  });

  it("a múltipla fica na ordem das opções", async () => {
    const code = `${UF}.value = ["SP", "PE"];`;
    const result = commit(await list(code, { multipleSelection: true }), "a", "1");
    expect(shown(result, "x")).toBe("PE,SP");
    expect(result.failed).toBe(false);
  });

  it("a troca feita ao carregar também é contada", async () => {
    const { opened } = await list("", {}, [`${UF}.setItems(["RJ"]);`]);
    expect(opened.failed).toBe(true);
  });
});

it("o erro ao receber o que mudou na tela é contado na conta que vem depois", async () => {
  const engine = await form(
    {
      a: { actions: { Format: "if (event.value === 'x') naoExiste();" } },
      t: { actions: { Calculate: "event.value = 1;" } },
    },
    ["t"],
  );
  expect(engine.run({ sync: [["a", "y"]], events: [] }).failed).toBe(false);
  expect(engine.run({ sync: [["a", "x"]], events: [] }).failed).toBe(true);
});

it("o formato feito fora do motor é o mesmo que ele faz", async () => {
  const formats = [
    'AFNumber_Format(2, 2, 0, 0, "R$ ", true);',
    'AFNumber_Format(2, 2, 1, 0, "R$ ", true);',
    'AFNumber_Format(3, 2, 2, 0, " kg", false);',
    'AFNumber_Format(0, 0, 3, 0, "", true);',
    'AFNumber_Format(1, 4, 0, 0, " m", false);',
    "AFPercent_Format(1, 2);",
  ];
  const values = [
    "0",
    "7",
    "-7",
    "0.005",
    "1.0050",
    "2.6750",
    "-0.0040",
    "999.9950",
    "1234567.891",
  ];
  for (const Format of formats) {
    const engine = await form({ a: { actions: { Format } } });
    for (const value of values) {
      const result = commit(engine, "a", value);
      expect(formattedNumber(value, [Format]), `${value} em ${Format}`).toBe(shown(result, "a"));
    }
  }
});

it("a opção marcada entra na conta, e a desmarcada pela tela sai dela", async () => {
  const option = (id: string, exportValues: string) => ({
    id,
    name: "plano",
    type: "radiobutton",
    value: "Off",
    exportValues,
    page: 0,
    actions: null,
  });
  const Calculate = ['event.value = Number(getField("plano").value) || 0;'];
  const total = { id: "t", name: "t", type: "text", value: "", page: 0 };
  const engine = await FormEngineCore.start(sandbox, wasm, {
    objects: new Map([
      ["plano", [option("p1", "10"), option("p2", "20")]],
      ["t", [{ ...total, actions: new Map([["Calculate", Calculate]]) }]],
    ]),
    calculationOrder: ["t"],
    scripts: new Map(),
    pages: 1,
  });
  const choose = (id: string): EngineResult =>
    engine.run({ sync: [], events: [{ id, name: "Action", value: true }] });
  expect(shown(choose("p1"), "t")).toBe(10);
  expect(shown(choose("p2"), "t")).toBe(20);
  expect(shown(engine.run({ sync: [["plano", null]], events: [] }), "t")).toBe(0);
});
