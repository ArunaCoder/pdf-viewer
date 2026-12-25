// A lista de recentes da tela inicial. O item cujo arquivo não está à mão continua nela, com
// o motivo: o pendrive e o servidor voltam, e tirar da lista é escolha de quem usa.
//
// A lista é uma parada só do Tab: as setas andam nela, Enter abre e Delete tira o item.

import { el } from "./dom";
import { icon } from "./icons";
import { type RecentEntry, type RecentState, recentState } from "./ipc";
import { button } from "./ui";

export interface RecentActions {
  open: (entry: RecentEntry) => void;
  remove: (entry: RecentEntry) => void;
  clear: () => void;
}

/** O texto do item que não abre; o que está no lugar não precisa de nenhum. */
export function stateText(state: RecentState): string | null {
  switch (state) {
    case "available":
      return null;
    case "missing":
      return "Não está mais nesta pasta";
    case "unreachable":
      return "Indisponível agora: a unidade ou a rede está fora do ar";
  }
}

/** O caminho do arquivo, para mostrar. A pasta que é a raiz da unidade já termina em barra. */
export function fullPath({ folder, name }: RecentEntry): string {
  return `${folder.replace(/\\$/, "")}\\${name}`;
}

/**
 * Leva o foco ao item da posição `position` da lista dentro de `root`, ou ao mais perto dela.
 * Com `control`, ao botão dele que esse seletor acha. `false` quando a lista está vazia.
 */
export function focusRecent(root: HTMLElement, position: number, control = ".recent-item") {
  const controls = [...root.querySelectorAll<HTMLElement>(control)];
  const target = controls[Math.min(Math.max(position, 0), controls.length - 1)];
  target?.focus();
  return target !== undefined;
}

/** A seção dos recentes. A lista aparece na hora, e cada item se corrige quando o Rust diz
 * onde está o arquivo dele — o servidor fora do ar leva segundos para não responder. */
export function recentSection(
  entries: readonly RecentEntry[],
  actions: RecentActions,
): HTMLElement {
  const list = el(
    "ul",
    { class: "recent-list" },
    entries.map((entry, index) => recentRow(entry, index === 0, actions)),
  );
  list.addEventListener("focusin", (event) => {
    // Quem volta à lista pelo Tab a encontra no item em que estava.
    const row = (event.target as Element).closest(".recent-row");
    for (const item of list.querySelectorAll<HTMLElement>(".recent-item")) {
      item.tabIndex = item.parentElement === row ? 0 : -1;
    }
  });
  list.addEventListener("keydown", (event) => onKey(event, list, entries, actions));
  return el("section", { class: "recent", attrs: { "aria-labelledby": "recent-title" } }, [
    el("header", { class: "recent-header" }, [
      el("h2", { attrs: { id: "recent-title" } }, [
        icon("clock", 16),
        el("span", { text: "Recentes" }),
      ]),
      button({
        label: "Limpar a lista",
        title: "Limpar a lista de recentes",
        size: "sm",
        onClick: actions.clear,
      }),
    ]),
    list,
  ]);
}

function onKey(
  event: KeyboardEvent,
  list: HTMLElement,
  entries: readonly RecentEntry[],
  actions: RecentActions,
): void {
  if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
  const row = (event.target as Element).closest(".recent-row");
  const position = row ? [...list.children].indexOf(row) : -1;
  const entry = entries[position];
  if (!entry) return;
  const commands: Record<string, () => unknown> = {
    ArrowDown: () => focusRecent(list, position + 1),
    ArrowUp: () => focusRecent(list, position - 1),
    Home: () => focusRecent(list, 0),
    End: () => focusRecent(list, entries.length - 1),
    Delete: () => actions.remove(entry),
  };
  const command = commands[event.key];
  if (!command) return;
  event.preventDefault();
  command();
}

function recentRow(entry: RecentEntry, first: boolean, actions: RecentActions): HTMLLIElement {
  const state = el("span", { class: "recent-state" });
  const nameId = `recent-name-${entry.id}`;
  const row = el("li", { class: "recent-row", dataset: { recent: String(entry.id) } }, [
    el(
      "button",
      {
        class: "recent-item",
        attrs: {
          type: "button",
          tabindex: first ? "0" : "-1",
          "aria-keyshortcuts": "Delete",
        },
        title: fullPath(entry),
        on: { click: () => actions.open(entry) },
      },
      [
        el("span", { class: "recent-icon" }, [icon("file-pdf", 18)]),
        el("span", { class: "recent-text" }, [
          el("span", { class: "recent-name", text: entry.name, attrs: { id: nameId } }),
          el("span", { class: "recent-where" }, [
            el("span", { class: "recent-folder", text: entry.folder }),
            state,
          ]),
        ]),
      ],
    ),
    button({
      icon: "x",
      title: "Tirar da lista",
      // Fora da ordem do Tab: o item em foco já sai com Delete.
      attrs: { "aria-describedby": nameId, tabindex: "-1" },
      size: "sm",
      class: "recent-remove",
      onClick: () => actions.remove(entry),
    }),
  ]);
  void recentState(entry.id)
    .then((found) => {
      const text = stateText(found);
      row.classList.toggle("unavailable", text !== null);
      state.replaceChildren(...(text === null ? [] : [icon("alert", 13), text]));
    })
    // Sem resposta, o item fica como está: clicar nele diz o que houve.
    .catch(() => undefined);
  return row;
}
