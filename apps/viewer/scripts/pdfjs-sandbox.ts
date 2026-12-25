// O interpretador dos cálculos de formulário do pdf.js, com o que ele não faz direito para quem
// escreve número e data à brasileira. O `vite.config.ts` grava a cópia corrigida em
// `public/pdfjs/`.

import { parseNumber } from "../src/form-numbers.ts";

interface Fix {
  from: string;
  to: string;
}

/// As listas de opções. As opções são as do arquivo, que a pessoa vê: o código que as troca é
/// contado como erro, e a lista fica com as que tem, para a conta ser com o que está na tela. O
/// valor que não é opção também se conta, em vez de sumir; ele vale na lista em que se escreve, e
/// no que já veio no arquivo. No pdf.js, o vazio não desfazia a escolha, e escolher pela posição
/// deixava a lista sem valor nenhum.
const LISTS = `Object.defineProperties(Field.prototype, Object.getOwnPropertyDescriptors({
  clearItems() {
    this._setItems([]);
  },
  deleteItemAt() {
    this._setItems(this._list().slice(1));
  },
  insertItemAt(name) {
    const items = this._list();
    if (name && !items.some(({ displayValue }) => displayValue === name)) {
      this._setItems([...items, { displayValue: name, exportValue: name }]);
    }
  },
  setItems(items) {
    const text = value => value?.toString() || "";
    this._setItems(Array.from(items, item => {
      const [displayValue, exportValue] = Array.isArray(item) ? item : [item, item];
      return { displayValue: text(displayValue), exportValue: text(exportValue) };
    }));
  },
  get currentValueIndices() {
    return this._isChoice ? this._currentValueIndices : 0;
  },
  set currentValueIndices(indices) {
    if (!this._isChoice) {
      return;
    }
    const asked = (Array.isArray(indices) ? indices : [indices]).filter(i => i !== -1);
    if (!asked.every(i => Number.isInteger(i) && this._items[i])) {
      this._refuse();
      return;
    }
    this.value = asked.map(i => this._items[i].exportValue);
    this._send({ id: this._id, siblings: this._siblings, value: this._value });
  },
  _list() {
    if (!this._isChoice) {
      throw new Error("Not a choice widget");
    }
    return this._items;
  },
  _setItems(items) {
    const same = (one, other) => one.displayValue === other?.displayValue && one.exportValue === other.exportValue;
    const now = this._list();
    if (items.length !== now.length || !now.every((item, i) => same(item, items[i]))) {
      this._refuse();
    }
  },
  _setChoiceValue(value) {
    const options = this._items.map(({ exportValue }) => exportValue);
    const asked = (Array.isArray(value) ? value : [value])
      .map(one => String(one ?? ""))
      .filter(one => one !== "" || options.includes(one));
    const known = asked.every(one => options.includes(one));
    const fits = this.multipleSelection ? known : asked.length < 2 && (known || this._acceptsText);
    const comesFromFile = this._value === null;
    if (!fits && !comesFromFile) {
      this._refuse();
    } else if (this.multipleSelection) {
      this._value = options.filter(option => asked.includes(option));
      this._currentValueIndices = options.flatMap((option, i) => asked.includes(option) ? [i] : []);
    } else {
      this._value = asked[0] ?? "";
      this._currentValueIndices = options.indexOf(this._value);
    }
  },
  _refuse() {
    this._send({ command: "error", value: "the list stays as it is" });
  }
}));`;

/// Um total errado é pior que nenhum: o que o pdf.js lê, soma ou mostra errado, e a correção.
const FIXES: Fix[] = [
  // Só é número o que está escrito como o do PDF: espaço e `0x10` também viravam um. O que a
  // pessoa escreveu à brasileira já chega traduzido (`src/form-fields.ts`).
  {
    from: `const _value = value.trim().replace(",", ".");
    this._value = !isNaN(_value) ? parseFloat(_value) : value;`,
    to: `const _value = value.trim();
    this._value = /^[+-]?(?:\\d+\\.?\\d*|\\.\\d+)$/.test(_value) ? parseFloat(_value) : value;`,
  },
  // `1.234,56` virava 1,234; `R$ 5,00`, nada; `12a`, 12. O que tem algarismo e não se lê deixa
  // o total em branco, em vez de ficar de fora dele sem ninguém saber.
  {
    from: `if (typeof str === "number") {
      return str;
    }
    if (typeof str !== "string") {
      return null;
    }
    str = str.trim().replace(",", ".");
    const number = parseFloat(str);
    return isNaN(number) || !isFinite(number) ? null : number;`,
    to: `if (typeof str === "number") {
      return Number.isFinite(str) ? str : null;
    }
    if (typeof str !== "string") {
      return null;
    }
    const readNumber = ${parseNumber.toString()};
    const number = readNumber(str, null);
    if (number === null && /\\d/.test(str) && globalThis.event?.name === "Calculate") {
      globalThis.event.value = "";
      throw new Error("a value is not a number");
    }
    return number;`,
  },
  // Entre -1 e 0 o sinal sumia, e -0,50 saía como 0,50. O que se arredonda a zero não tem sinal.
  {
    from: `if (intPart < 0) {
        sign = "-";`,
    to: `if (intPart < 0 || Object.is(intPart, -0) && /[1-9]/.test(decPart)) {
        sign = "-";`,
  },
  {
    from: "const sign = Math.sign(value);",
    to: "const sign = Number((Math.abs(value) * (1 + 2 ** -51)).toFixed(MathClamp(nDec, 0, 20))) === 0 ? 0 : Math.sign(value);",
  },
  // `1,005` fica um nada abaixo de si mesmo na memória, e perdia o centavo ao arredondar.
  {
    from: "Math.abs(arg - intPart).toFixed(nPrecision)",
    to: "(Math.abs(arg) * (1 + 2 ** -51) - Math.abs(intPart)).toFixed(nPrecision)",
  },
  // O negativo "em vermelho" saía sem o sinal, e a cor não vai para a impressão.
  {
    from: "if (sign === -1 && bCurrencyPrepend && negStyle === 0) {",
    to: "if (sign === -1 && (negStyle === 1 || bCurrencyPrepend && negStyle === 0)) {",
  },
  // O zero passava por fora de qualquer faixa.
  {
    from: `AFRange_Validate(bGreaterThan, nGreaterThan, bLessThan, nLessThan) {
    const event = globalThis.event;
    if (!event.value) {`,
    to: `AFRange_Validate(bGreaterThan, nGreaterThan, bLessThan, nLessThan) {
    const event = globalThis.event;
    if (!event.value && event.value !== 0) {`,
  },
  // 31/02 virava 3 de março, e o mês 13, janeiro do ano seguinte: a data só vale se, escrita de
  // novo no mesmo formato, dá os mesmos números. O mês por extenso também se escreve com número.
  {
    from: `if (date) {
      return date;
    }
    date = Date.parse(cDate);
    return isNaN(date) ? null : new Date(date);`,
    to: `if (!date || isNaN(date)) {
      return null;
    }
    const numbers = text => (text.match(/\\d+/g) ?? []).map(part => parseInt(part, 10) % 100);
    const formats = [cFormat, String(cFormat).replace(/m{3,}/g, "mm").replace(/d{3,}/g, "")];
    const same = format => {
      const written = numbers(this._util.printd(format, date));
      return numbers(cDate).every((part, i) => i >= written.length || part === written[i]);
    };
    return typeof cDate !== "string" || formats.some(same) ? date : null;`,
  },
  // `getField("total")` achava "subtotal".
  {
    from: "if (name.endsWith(cName)) {",
    to: `if (name.endsWith("." + cName)) {`,
  },
  // O código que escreve num campo mandava o valor sem o formato, e o campo ficaria com o texto
  // de antes no arquivo salvo.
  {
    from: `data[prop] = prop === "value" ? obj._getValue() : obj[prop];`,
    to: `data[prop] = prop === "value" ? obj._getValue() : obj[prop];
        if (prop === "value") {
          data.formattedValue = formattedText(obj, data.value);
        }`,
  },
  {
    from: "class ProxyHandler {",
    to: `function formattedText(obj, value) {
  if (!obj._actions?.has("Format")) {
    return null;
  }
  const running = globalThis.event;
  const event = globalThis.event = new Event({
    name: "Format",
    value
  });
  event.value = value;
  event.source = event.target = obj._appObjects[obj._id]?.wrapped;
  try {
    obj._runActions(event);
    return event.value?.toString?.() ?? null;
  } finally {
    globalThis.event = running;
  }
}
class ProxyHandler {`,
  },
  {
    from: "class RadioButtonField extends Field {",
    to: `${LISTS}
class RadioButtonField extends Field {`,
  },
  {
    from: "this._items = data.items || [];",
    to: `this._items = data.items || [];
    this._acceptsText = data.acceptsText === true;`,
  },
  {
    from: `["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]`,
    to: `["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"]`,
  },
  {
    from: `["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]`,
    to: `["domingo", "segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado"]`,
  },
];

/** Como um trecho do interpretador aparece no arquivo: dentro de um texto entre aspas. */
function quoted(code: string): string {
  return JSON.stringify(code).slice(1, -1);
}

/** O `pdf.sandbox.mjs` do pdf.js com as correções; falha se uma versão nova mudou o trecho. */
export function fixedSandbox(source: string): string {
  return FIXES.reduce((code, { from, to }) => {
    const target = quoted(from);
    if (code.split(target).length !== 2) throw new Error(`pdf.js sandbox changed: ${from}`);
    return code.replace(target, () => quoted(to));
  }, source);
}
