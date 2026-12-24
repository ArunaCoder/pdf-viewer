// As peças com que os diálogos perguntam páginas — o de impressão e o de extração. Os números
// são os do documento, os mesmos da barra.

import { el } from "./dom";
import { labelOf, pageName } from "./page-labels";
import type { Numbering } from "./print-plan";

export function radio(group: string, value: string, checked: boolean): HTMLInputElement {
  const input = el("input", { attrs: { type: "radio", name: group, value } });
  input.checked = checked;
  return input;
}

/** O botão de opção com o texto dele, que também o aciona. */
export function radioOption(input: HTMLInputElement, text: string): HTMLElement {
  return el("label", { class: "form-option" }, [input, el("span", { text })]);
}

/** O texto da opção que escolhe a página à vista. */
export function currentPageText({ current, total, labels }: Numbering): string {
  const number = labelOf(labels, current) ?? String(current);
  return number === String(current)
    ? `Página atual (${current})`
    : `Página atual: ${pageName(labels, current, total)}`;
}

/** O campo do intervalo; digitar nele já é escolher `option`. */
export function rangeInput(option: HTMLInputElement, errorId: string): HTMLInputElement {
  return el("input", {
    class: "input form-range",
    attrs: {
      type: "text",
      placeholder: "1-3, 7",
      autocomplete: "off",
      spellcheck: "false",
      "aria-label": "Intervalo de páginas",
      "aria-describedby": errorId,
    },
    on: {
      input: () => {
        option.checked = true;
      },
    },
  });
}

/** O que dizer do intervalo que não se entende ou cita página que não existe. */
export function rangeProblem({ total, labels }: Numbering): string {
  const number = (page: number): string => labelOf(labels, page) ?? String(page);
  return total === 1
    ? `Este documento só tem a página ${number(1)}.`
    : `Digite páginas de ${number(1)} a ${number(total)}, separadas por vírgula. O hífen marca uma faixa.`;
}
