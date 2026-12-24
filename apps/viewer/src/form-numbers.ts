// O número como a pessoa o escreve num formulário: `1.234,56`, `1.234`, `R$ 1.234,56`. Só
// conta, sem DOM nem pdf.js.

/**
 * O número que `text` escreve; `null` se não dá para ter certeza. Com os dois separadores, o
 * último é o dos decimais; o que se repete é o dos milhares. O caso ambíguo é um separador só,
 * seguido de três algarismos: `grouping` diz qual deles separa milhares, ou `null` se nenhum.
 *
 * É levada também para dentro do motor (`scripts/pdfjs-sandbox.ts`): não pode usar nada de fora
 * de si.
 */
export function parseNumber(text: string, grouping: string | null): number | null {
  const compact = text
    .replace(/\s|R?\$|€/g, "")
    .replace("\u2212", "-")
    .replace(/^\((.+)\)$/, "-$1");
  const [, sign = "", body = ""] = /^([+-]?)(\d[\d.,']*|[.,]\d+)$/.exec(compact) ?? [];
  if (body === "") return null;
  const separators = body.match(/[.,']/g) ?? [];
  const last = separators.at(-1) ?? "";
  const onlyThousands =
    new Set(separators).size === 1 &&
    (separators.length > 1 ||
      last === "'" ||
      (last === grouping && /^[1-9]\d{0,2}[.,]\d{3}$/.test(body)));
  const point = onlyThousands || last === "" ? body.length : body.lastIndexOf(last);
  const whole = body.slice(0, point);
  const [first = "", ...groups] =
    separators[0] === undefined ? [whole] : whole.split(separators[0]);
  const wellGrouped =
    /^\d*$/.test(first) &&
    groups.every((group) => /^\d{3}$/.test(group)) &&
    (groups.length === 0 || (first.length > 0 && first.length <= 3));
  if (!wellGrouped) return null;
  const value = Number(`${sign}0${first}${groups.join("")}.${body.slice(point + 1)}0`);
  return Number.isFinite(value) ? value : null;
}

/** O número em texto, como o PDF o guarda: ponto decimal e nada de milhares. */
export function numberText(value: number): string {
  return Number.isFinite(value) ? String(Number(value.toPrecision(15))) : "";
}

/**
 * O número `value`, guardado num campo, no formato que o código do campo lhe dá; `null` quando o
 * código não é só a função do PDF que formata número, ou quando não há certeza do que `value` diz.
 *
 * É levada também para dentro do pdf.js (`vite.config.ts`): não pode usar nada de fora de si.
 */
export function formattedNumber(value: unknown, code: readonly string[] = []): string | null {
  const call =
    /^\s*AF(Number|Percent)_Format\(\s*"?(\d{1,2})"?\s*,\s*"?([0-4])"?\s*(?:,\s*"?(\d)"?\s*,\s*"?\d"?\s*,\s*"([^"\\]*)"\s*,\s*(true|false)\s*)?\)\s*(?:;\s*)?$/;
  const [, kind, digits, style, negative, currency, before] = call.exec(code.join("\n")) ?? [];
  const isPercent = kind === "Percent";
  const isNumber = typeof value === "string" && /^-?\d{1,15}(?:\.\d+)?$/.test(value);
  if (!isNumber || kind === undefined || isPercent !== (currency === undefined)) return null;
  const thousands = [",", "", ".", "", "'"][Number(style)] ?? "";
  const point = [".", ".", ",", ",", "."][Number(style)] ?? ".";
  // `1.234` pode ser o que alguém escreveu por mil duzentos e trinta e quatro.
  if (point === "," && Number(digits) < 3 && /^-?[1-9]\d{0,2}\.\d{3}$/.test(value)) return null;
  const number = Number(value) * (isPercent ? 100 : 1);
  // `1.005` fica um nada abaixo de si mesmo na memória: sem o empurrão, perderia o centavo.
  const text = (Math.abs(number) * (1 + 2 ** -51)).toFixed(Math.min(Number(digits), 20));
  const [whole = "", ...fraction] = text.split(".");
  const written = [whole.replace(/\B(?=(?:\d{3})+$)/g, thousands), ...fraction].join(point);
  const unit = currency ?? "%";
  const shown = before === "true" ? unit + written : written + unit;
  if (number >= 0 || !/[1-9]/.test(text)) return shown;
  return negative === "2" || negative === "3" ? `(${shown})` : `-${shown}`;
}
