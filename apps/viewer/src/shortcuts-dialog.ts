// A lista de atalhos. Os nomes e as teclas saem da tabela de comandos; aqui fica só a ordem em
// que são mostrados, e um teste confere que nenhum comando ficou de fora.

import { COMMANDS, type CommandId, comboText, commandName } from "./commands";
import { el } from "./dom";
import { button, modal } from "./ui";

export const SHORTCUT_GROUPS: ReadonlyArray<readonly [title: string, commands: CommandId[]]> = [
  [
    "Arquivo",
    [
      "open",
      "save",
      "saveCopy",
      "print",
      "extractPages",
      "joinFiles",
      "exportText",
      "reload",
      "properties",
    ],
  ],
  [
    "Abas",
    [
      "nextTab",
      "previousTab",
      "goToTab",
      "lastTab",
      "moveTabLeft",
      "moveTabRight",
      "closeTab",
      "reopenTab",
    ],
  ],
  [
    "Páginas",
    [
      "goToPage",
      "nextPage",
      "previousPage",
      "firstPage",
      "lastPage",
      "back",
      "forward",
      "bookmark",
    ],
  ],
  ["Leitura", ["pageDown", "pageUp", "scrollDown", "scrollUp", "scrollRight", "scrollLeft"]],
  ["Mouse na página", ["selectTool", "handTool", "zoomArea", "copyRegion", "selectAll"]],
  ["Anotação", ["annotate", "highlight", "undo", "redo"]],
  ["Busca", ["find", "findNext", "findPrevious"]],
  ["Zoom", ["zoomIn", "zoomOut", "fitPage", "actualSize", "fitWidth"]],
  ["Página", ["rotateRight", "rotateLeft", "nightMode"]],
  [
    "Janela",
    [
      "sidebar",
      "attachments",
      "split",
      "scrollTogether",
      "nextArea",
      "previousArea",
      "fullscreen",
      "presentation",
      "settings",
      "shortcuts",
    ],
  ],
];

/** O que o mouse faz sem botão na tela que o diga. */
const MOUSE: ReadonlyArray<readonly [action: string, gestures: string[]]> = [
  ["Arrastar a página, com qualquer ferramenta", ["Espaço + arrastar"]],
  ["Aumentar e diminuir o zoom", ["Ctrl + roda"]],
  ["Voltar e avançar", ["Botões laterais"]],
  ["Fechar uma aba", ["Botão do meio na aba"]],
  ["Mudar uma aba de lugar", ["Arrastar a aba"]],
  ["Rolar as abas", ["Roda sobre elas"]],
  ["Selecionar páginas para extrair", ["Ctrl + clique na miniatura", "Shift + clique"]],
];

/** Combinações que não dizem nada a quem lê: outras formas de o teclado contar o `Ctrl +`, e
 * teclas que já trazem o nome gravado. */
const UNLISTED: ReadonlySet<string> = new Set([
  "ctrl+=",
  "ctrl+shift++",
  "browserback",
  "browserforward",
]);

/** Acima disto, as teclas de um comando são uma sequência, e bastam a primeira e a última. */
const MAX_LISTED = 3;

function shortcutsOf(id: CommandId): string[] {
  const names = COMMANDS[id].keys.filter((combo) => !UNLISTED.has(combo)).map(comboText);
  return names.length > MAX_LISTED ? [`${names[0]} a ${names.at(-1)}`] : names;
}

export function showShortcuts(): void {
  const { body, footer, close } = modal({
    title: "Atalhos de teclado",
    icon: "keyboard",
    size: "lg",
  });
  // Rolar a lista com as setas, sem mouse, exige que ela receba o foco.
  body.tabIndex = 0;
  body.append(
    el("div", { class: "shortcuts" }, [
      ...SHORTCUT_GROUPS.map(([title, commands]) =>
        group(
          title,
          commands.map((id) => [commandName(id), shortcutsOf(id)]),
        ),
      ),
      group("Mouse", MOUSE),
    ]),
  );
  footer.append(button({ label: "Fechar", variant: "primary", onClick: close }));
}

function group(
  title: string,
  rows: ReadonlyArray<readonly [name: string, keys: string[]]>,
): HTMLElement {
  return el("section", { attrs: { "aria-label": title } }, [
    el("h3", { text: title }),
    el(
      "dl",
      {},
      rows.map(([name, keys]) =>
        el("div", { class: "shortcut" }, [
          el("dt", { text: name }),
          el(
            "dd",
            {},
            keys.flatMap((key, index) => [index === 0 ? null : " ou ", el("kbd", { text: key })]),
          ),
        ]),
      ),
    ),
  ]);
}
