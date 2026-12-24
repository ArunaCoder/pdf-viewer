// "Selecionar tudo" vale para o documento, e não para a interface em volta dele.

import { el } from "./dom";

/**
 * Uma ponta invisível da seleção, para antes e depois das páginas. O pdf.js só copia o
 * documento inteiro — e não apenas as páginas já desenhadas — quando a seleção contém o
 * marcador oculto que ele põe antes delas; e o navegador recolhe a seleção até o primeiro
 * texto que se desenha, deixando o marcador de fora se não houver nenhum antes dele.
 */
export function selectionEdge(): HTMLElement {
  return el("span", {
    class: "selection-edge",
    text: "\u00a0",
    attrs: { "aria-hidden": "true" },
  });
}
