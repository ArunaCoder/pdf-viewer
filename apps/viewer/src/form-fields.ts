// O que se tira dos campos de um formulário antes de rodar os cálculos dele: quais são, como
// cada um escreve número, e o que dizer quando um valor é recusado. Só conta, sem DOM nem pdf.js.

import type { EngineStart, FieldEvent } from "./form-engine-core";
import { numberText, parseNumber } from "./form-numbers";

/** Um campo como o `getFieldObjects` do pdf.js o dá, no que interessa aqui. */
export interface FieldObject {
  id: string;
  type?: string;
  value?: unknown;
  exportValues?: unknown;
  /** As opções de uma lista. */
  items?: ReadonlyArray<{ exportValue?: unknown }>;
  multipleSelection?: unknown;
  /** Do pdf.js corrigido: a lista aceita também o que se escreve nela. */
  acceptsText?: unknown;
  /** Quantas letras cabem num campo de texto; zero, sem limite. */
  charLimit?: unknown;
  comb?: unknown;
  multiline?: unknown;
  actions?: ReadonlyMap<string, string[]> | null;
  [extra: string]: unknown;
}

interface NumberFormat {
  /** A vírgula é a dos decimais. */
  comma: boolean;
  decimals: number;
  percent: boolean;
}

/** O que cabe num campo de texto. */
interface TextRoom {
  /** Quantas letras; zero, sem limite. */
  limit: number;
  /** Dividido em casas, uma por letra. */
  cells: boolean;
  lines: boolean;
}

/** O que se pode escolher numa lista. */
interface Choices {
  options: ReadonlySet<string>;
  multiple: boolean;
  acceptsText: boolean;
}

export interface FormField {
  name: string;
  kind: "text" | "choice" | "button";
  /** Onde ele aparece: o mesmo campo pode estar em várias páginas. */
  widgets: ReadonlyArray<{ id: string; exportValue: string }>;
  /** O valor no arquivo, já na forma do motor. */
  fileValue: string | string[];
  number: NumberFormat | null;
  room: TextRoom;
  choices: Choices;
  scripts: ReadonlyMap<string, string[]>;
  calculated: boolean;
}

export interface FormPlan {
  fields: readonly FormField[];
  byId: ReadonlyMap<string, FormField>;
  /** Algum campo é calculado. */
  calculates: boolean;
  /** Algum campo calculado está fora da ordem de cálculo, e por isso leitor nenhum o calcula. */
  skipsSome: boolean;
  /** Sem formato declarado, a vírgula é a dos decimais. */
  comma: boolean;
  /** Algum código troca ou corta texto: espera o que a pessoa escreveu, e não um número. */
  readsText: boolean;
  start: EngineStart;
}

/** O que um campo faz com o valor; o resto — mouse, foco, página — não é cálculo. */
const FIELD_SCRIPTS = ["Keystroke", "Validate", "Calculate", "Format"];

/** O código do documento que não é função dos campos: o que ele faz ao abrir, salvar, imprimir. */
const DOCUMENT_EVENTS = new Set([
  "OpenAction",
  "WillClose",
  "WillSave",
  "DidSave",
  "WillPrint",
  "DidPrint",
]);

/**
 * Quanto se examina, na página, do código de um campo e do documento inteiro: aqui não há prazo,
 * como há no motor. As funções do PDF que se procuram vêm logo no começo do código do campo.
 */
const MAX_FIELD_CODE = 10_000;
const MAX_CODE = 2_000_000;

/** O código que `field` roda nesses momentos, até onde se examina. */
function codeOf(scripts: ReadonlyMap<string, string[]>, ...moments: string[]): string {
  return moments
    .flatMap((moment) => scripts.get(moment) ?? [])
    .join("\n")
    .slice(0, MAX_FIELD_CODE);
}

const NUMBER_CALL = /AF(Number|Percent)_(?:Keystroke|Format)\(\s*"?(\d+)"?\s*,\s*"?(\d)"?/;

const TREATS_TEXT = /\.\s*(?:replace|replaceAll|split)\s*\(/;

/** Se algum código troca ou corta texto; o que é grande demais para se examinar, talvez. */
function treatsText(scripts: readonly string[]): boolean {
  const size = scripts.reduce((total, code) => total + code.length, 0);
  return size > MAX_CODE || scripts.some((code) => TREATS_TEXT.test(code));
}

function numberFormat(scripts: ReadonlyMap<string, string[]>): NumberFormat | null {
  const [, kind, decimals, style] = NUMBER_CALL.exec(codeOf(scripts, "Format", "Keystroke")) ?? [];
  if (kind === undefined) return null;
  return {
    comma: style === "2" || style === "3",
    decimals: Number(decimals),
    percent: kind === "Percent",
  };
}

function kindOf(type: string | undefined): FormField["kind"] | null {
  if (type === "text") return "text";
  if (type === "combobox" || type === "listbox") return "choice";
  return type === "checkbox" || type === "radiobutton" ? "button" : null;
}

/** O código que confere uma data ou hora: o pdf.js o entrega junto do que a formata. */
const isDateCheck = (code: string): boolean =>
  /AF(?:Date|Time)_Keystroke/.test(code.slice(0, MAX_FIELD_CODE));

/** O código do campo que é cálculo, por momento. */
function fieldScripts({ actions }: FieldObject): Map<string, string[]> {
  const scripts = new Map([...(actions ?? [])].filter(([on]) => FIELD_SCRIPTS.includes(on)));
  const format = scripts.get("Format") ?? [];
  if (scripts.has("Keystroke") || !format.some(isDateCheck)) return scripts;
  scripts.set("Keystroke", format.filter(isDateCheck));
  scripts.set(
    "Format",
    format.filter((code) => !isDateCheck(code)),
  );
  return scripts;
}

/** O valor de um campo no arquivo; a lista com várias escolhidas as traz todas. */
function fileValue(value: unknown): string | string[] {
  if (Array.isArray(value)) return value.map(String);
  return typeof value === "string" ? value : "";
}

function fieldFrom(name: string, objects: readonly FieldObject[]): FormField | null {
  const widgets = objects.filter(({ type }) => kindOf(type) !== null);
  const [first] = widgets;
  const kind = kindOf(first?.type);
  if (!first || kind === null) return null;
  const scripts = fieldScripts(first);
  return {
    name,
    kind,
    widgets: widgets.map(({ id, exportValues }) => ({
      id,
      exportValue: typeof exportValues === "string" ? exportValues : "",
    })),
    fileValue: fileValue(first.value),
    number: kind === "text" ? numberFormat(scripts) : null,
    room: {
      limit: typeof first.charLimit === "number" ? first.charLimit : 0,
      cells: first.comb === true,
      lines: first.multiline === true,
    },
    choices: {
      options: new Set((first.items ?? []).map(({ exportValue }) => String(exportValue ?? ""))),
      multiple: first.multipleSelection === true,
      acceptsText: first.acceptsText === true,
    },
    scripts,
    calculated: scripts.has("Calculate"),
  };
}

export function formPlan(
  objects: ReadonlyMap<string, readonly FieldObject[]>,
  order: readonly string[] | null,
  documentScripts: ReadonlyMap<string, string[]> | null,
  pages: number,
): FormPlan {
  const fields: FormField[] = [];
  for (const [name, own] of objects) {
    const field = fieldFrom(name, own);
    if (field) fields.push(field);
  }
  const scripts = new Map(
    [...(documentScripts ?? [])]
      .filter(([name]) => !DOCUMENT_EVENTS.has(name))
      .map(([name, code]) => [`document:${name}`, code] as const),
  );
  const styles = fields.flatMap(({ number }) => (number ? [number.comma] : []));
  const comma = styles.length === 0 || styles.includes(true);
  const read = fields.map((field) => ({ ...field, fileValue: valueInFile(field, comma) }));
  const byName = new Map(read.map((field) => [field.name, field]));
  const byId = new Map<string, FormField>();
  for (const [name, own] of objects) {
    const field = byName.get(name);
    // O número do objeto que só agrupa os outros também é o do campo.
    if (field) for (const { id } of own) byId.set(id, field);
  }
  const calculated = read.filter((field) => field.calculated);
  const listed = new Set((order ?? []).map((id) => byId.get(id)));
  return {
    fields: read,
    byId,
    calculates: calculated.length > 0,
    skipsSome: calculated.some((field) => !listed.has(field)),
    comma,
    readsText: treatsText(
      [scripts, ...read.map((field) => field.scripts)].flatMap((code) => [...code.values()].flat()),
    ),
    start: {
      objects: new Map(
        [...objects].map(([name, own]) => [
          name,
          own.map((object) => forEngine(object, byName.get(name))),
        ]),
      ),
      calculationOrder: order === null ? null : [...order],
      scripts,
      pages,
    },
  };
}

/** O campo como o motor o recebe: sem as ações que não são cálculo, e com o valor já lido. */
function forEngine(object: FieldObject, field: FormField | undefined): object {
  // A data entra e sai como texto: o seletor de data do pdf.js erra o dia quando muda o fuso.
  const { datetimeFormat, hasDatetimeHTML, ...rest } = object;
  return {
    ...rest,
    actions: fieldScripts(object),
    ...(field?.kind === "text" && kindOf(object.type) === "text" ? { value: field.fileValue } : {}),
  };
}

/** Se `text` está escrito como o PDF guarda número: só algarismos e um ponto decimal. */
function isPlainNumber(text: string): boolean {
  return /^[+-]?\d+(?:\.\d+)?$/.test(text);
}

/**
 * O valor que o arquivo guarda. `1.234` é ambíguo: o leitor que calcula o guardou como decimal,
 * e o que não calcula, como a pessoa escreveu. Só é decimal onde cabem três casas.
 */
function valueInFile(field: FormField, comma: boolean): string | string[] {
  const { fileValue: value, number, calculated } = field;
  if (field.kind !== "text" || typeof value !== "string") return value;
  const decimal = calculated || (number !== null && (!number.comma || number.decimals >= 3));
  if (decimal && isPlainNumber(value)) return value;
  return readable(value, number, comma) ?? value;
}

/** O número que a pessoa escreveu num campo, na forma do PDF; `null` se não é um. */
function readable(text: string, number: NumberFormat | null, comma: boolean): string | null {
  const decimalComma = number?.comma ?? comma;
  if (number === null) {
    // Num campo sem formato pode haver qualquer coisa: só se mexe no que tem cara de número.
    if (!/[.,$]/.test(text) || text.includes("(")) return null;
    const value = parseNumber(text, decimalComma ? "." : ",");
    return value === null ? null : numberText(value);
  }
  const percent = number.percent && /%\s*$/.test(text);
  const value = parseNumber(percent ? text.replace(/%\s*$/, "") : text, decimalComma ? "." : ",");
  if (value === null) return null;
  return numberText(percent ? value / 100 : value);
}

/** O texto do campo na forma do motor. */
export function engineText(plan: FormPlan, field: FormField, text: string): string {
  if (field.number === null && text.includes(",") && plan.readsText) return text;
  return readable(text, field.number, plan.comma) ?? text;
}

/** Se mudar `field` tem consequência: outro campo é calculado, ou ele próprio tem regra. */
export function hasEffect(plan: FormPlan, field: FormField): boolean {
  return plan.calculates || field.scripts.size > 0;
}

/** O que contar ao motor quando a pessoa termina de mudar `field`, que agora vale `value`. */
export function changeEvents(
  field: FormField,
  id: string,
  value: string | string[] | boolean,
): FieldEvent[] {
  if (field.kind === "button") return [{ id, name: "Action", value }];
  if (field.kind === "text") {
    const text = String(value);
    // A função do formato quer a vírgula no lugar, e devolve o número.
    const byComma =
      field.number?.comma === true &&
      isPlainNumber(text) &&
      /AF(?:Number|Percent)_/.test(codeOf(field.scripts, "Keystroke"));
    const typed = byComma ? text.replace(".", ",") : text;
    return [{ id, name: "Keystroke", value: typed, willCommit: true }];
  }
  const chosen = typeof value === "boolean" ? "" : value;
  return [
    { id, name: "Keystroke", value: chosen, change: chosen, changeEx: chosen },
    { id, name: "Action", value: chosen },
  ];
}

/** Um valor que veio do motor, como o campo o guarda e mostra. */
export interface Presented {
  stored: string;
  /** O texto que se mostra no lugar do valor; `null` quando é o próprio valor. */
  formatted: string | null;
  /** Nada se cortou para caber no campo. */
  whole: boolean;
}

export function presented(
  plan: FormPlan,
  field: FormField,
  value: string | number | null,
  formatted: string | null,
): Presented {
  const { limit, cells, lines } = field.room;
  const inLine = (text: string): string => (lines ? text : text.replaceAll(/[\r\n]+/g, ""));
  const fitting = (text: string): string => (limit > 0 ? text.slice(0, limit) : text);
  const stored = inLine(
    typeof value === "number" ? written(plan, field, value, formatted) : (value ?? ""),
  );
  // Num campo com formato, o número é o valor, e não o que se lê nele: cortado, seria outro.
  const kept = typeof value === "number" && formatted !== null ? stored : fitting(stored);
  // O formato foi feito do valor inteiro.
  if (formatted === null || kept !== stored) {
    return { stored: kept, formatted: null, whole: kept === stored };
  }
  const text = inLine(formatted);
  // Só as casas têm lugar contado: fora delas, o texto do formato pode passar do limite do valor.
  const shown = cells ? fitting(text) : text;
  return { stored, formatted: shown, whole: shown === text };
}

/** O número `value` em texto, como o campo o guarda. */
function written(
  plan: FormPlan,
  field: FormField,
  value: number,
  formatted: string | null,
): string {
  const text = numberText(value);
  // Sem formato, o que se lê na tela é o próprio valor: `1.234` seria lido como mil e tantos.
  if (formatted === null) {
    return plan.comma && field.number === null ? text.replace(".", ",") : text;
  }
  // Um zero a mais não muda o número, e quem abrir o arquivo não o toma por milhar.
  return /^-?[1-9]\d{0,2}\.\d{3}$/.test(text) ? `${text}0` : text;
}

/**
 * O que a lista passa a ter escolhido quando o motor lhe dá `value`, na ordem das opções; `null`
 * se ela não pode ficar assim.
 */
export function chosen(
  { choices: { options, multiple, acceptsText } }: FormField,
  value: string | string[],
): string[] | null {
  const asked = new Set([value].flat().filter((one) => one !== "" || options.has(one)));
  const known = [...asked].every((one) => options.has(one));
  if (multiple) return known ? [...options].filter((option) => asked.has(option)) : null;
  return asked.size < 2 && (known || acceptsText) ? [...asked] : null;
}

// Os espaços em volta de um valor que falta contam uma vez só: com duas repetições vizinhas deles,
// o exame cresceria com o quadrado do tamanho do código.
const RANGE =
  /AFRange_Validate\(\s*(true|false)\s*,\s*(?:(?:"?(-?[\d.]+)"?|"")\s*)?,\s*(true|false)\s*,\s*(?:"?(-?[\d.]+))?/;

/** Por que o campo recusou `text`. As palavras são do app; do PDF, só o número e o formato. */
export function refusal(field: FormField, text: string): string {
  const code = codeOf(field.scripts, "Keystroke", "Validate", "Format");
  if (field.number && !isPlainNumber(text)) return "Este campo só aceita números.";
  const [, format] = /AF(?:Date|Time)_KeystrokeEx\(\s*["']([^"']{1,30})["']/.exec(code) ?? [];
  if (format !== undefined && /^[dmyhMHst\s/.:,-]+$/.test(format)) {
    const pattern = format.replaceAll("y", "a").replaceAll(/m{3,}/g, "mês");
    return `Este campo pede uma data ou hora que exista, no formato ${pattern}.`;
  }
  const [, mask] = /AFSpecial_KeystrokeEx\(\s*["']([^"']{1,30})["']/.exec(code) ?? [];
  if (mask !== undefined && /^[9AOX\s/.()-]+$/.test(mask)) {
    return `Este campo pede o formato ${mask}.`;
  }
  return rangeRefusal(code, field.number?.percent === true) ?? "Este campo não aceita esse valor.";
}

function rangeRefusal(code: string, percent: boolean): string | null {
  const [, above, low, below, high] = RANGE.exec(code) ?? [];
  const brazilian = (value: string | undefined): string | null => {
    const number = Number(value);
    if (value === undefined || Number.isNaN(number)) return null;
    return number.toLocaleString("pt-BR", { style: percent ? "percent" : "decimal" });
  };
  const from = above === "true" ? brazilian(low) : null;
  const to = below === "true" ? brazilian(high) : null;
  if (from !== null && to !== null) return `Este campo aceita valores de ${from} a ${to}.`;
  if (from !== null) return `Este campo aceita valores a partir de ${from}.`;
  return to === null ? null : `Este campo aceita valores até ${to}.`;
}
