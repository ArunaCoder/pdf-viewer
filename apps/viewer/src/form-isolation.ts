// Os campos de formulário de cada documento, separados dos dos outros.
//
// O pdf.js foi feito para um documento por janela. Ele procura os campos ligados entre si — o
// mesmo nome em várias páginas, o que o botão "Limpar" apaga — na janela inteira, pelo número
// do objeto; e dois arquivos do mesmo modelo têm os mesmos números e os mesmos nomes. A cada
// gesto num documento, só os campos dele ficam com o atributo por onde o pdf.js os procura: o
// gesto é de um documento por vez, mesmo com dois à vista.
//
// Os botões de opção se excluem sozinhos, no navegador, entre os de mesmo nome no mesmo
// `<form>`: por isso cada documento fica dentro do seu.

import { el } from "./dom";

const FOUND_BY = "data-element-id";
const SET_ASIDE = "data-other-element-id";

const areas = new Set<HTMLElement>();

/** O elemento do campo `id` em `root`; `null` se a página dele não está desenhada. */
export function fieldElement(root: HTMLElement, id: string): Element | null {
  const name = CSS.escape(id);
  return root.querySelector(`[${FOUND_BY}="${name}"], [${SET_ASIDE}="${name}"]`);
}

/** O número do campo que `target` é; `null` se não é um. */
export function fieldId(target: EventTarget | null): string | null {
  if (!(target instanceof Element)) return null;
  return target.getAttribute(FOUND_BY) ?? target.getAttribute(SET_ASIDE);
}

function rename(area: HTMLElement, from: string, to: string): void {
  for (const field of area.querySelectorAll(`[${from}]`)) {
    field.setAttribute(to, field.getAttribute(from) ?? "");
    field.removeAttribute(from);
  }
}

function claim(owner: HTMLElement): void {
  for (const area of areas) {
    if (area === owner) rename(area, SET_ASIDE, FOUND_BY);
    else rename(area, FOUND_BY, SET_ASIDE);
  }
}

export interface FormArea {
  root: HTMLFormElement;
  destroy: () => void;
}

/** A área de um documento, com os campos dele só dele. */
export function formArea(children: HTMLElement[]): FormArea {
  const root = el(
    "form",
    {
      class: "viewer-area",
      // O que se digita num documento não vira sugestão para outro.
      attrs: { autocomplete: "off", novalidate: "" },
      // Enter num campo enviaria o formulário, e a janela sairia do app.
      on: { submit: (event) => event.preventDefault() },
    },
    children,
  );
  // Na captura, antes de o pdf.js tratar o mesmo gesto.
  for (const type of ["input", "change", "click"]) {
    root.addEventListener(type, () => claim(root), true);
  }
  areas.add(root);
  return { root, destroy: () => areas.delete(root) };
}
