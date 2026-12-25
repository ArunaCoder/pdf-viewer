// A tabela de comandos do app: o nome de cada um e as teclas que o acionam. O teclado, os
// menus, as dicas dos botões e o README saem daqui, e por isso não divergem.

/**
 * Onde o comando vale: `app`, com ou sem documento; `document`, no documento ativo;
 * `reading`, no documento ativo e só quando a tecla não pertence a quem está com o foco —
 * um campo, uma lista, um botão.
 */
export type CommandScope = "app" | "document" | "reading";

interface CommandSpec {
  readonly label: string;
  readonly scope: CommandScope;
  /** As combinações, na forma de `comboOf`; a primeira é a que a interface mostra. */
  readonly keys: readonly [string, ...string[]];
}

export const COMMANDS = {
  open: { label: "Abrir PDF…", scope: "app", keys: ["ctrl+o"] },
  save: { label: "Salvar", scope: "document", keys: ["ctrl+s"] },
  saveCopy: { label: "Salvar cópia…", scope: "document", keys: ["ctrl+shift+s"] },
  print: { label: "Imprimir…", scope: "document", keys: ["ctrl+p", "ctrl+shift+p"] },
  extractPages: { label: "Extrair páginas…", scope: "document", keys: ["ctrl+shift+e"] },
  joinFiles: { label: "Juntar PDFs…", scope: "app", keys: ["ctrl+shift+j"] },
  exportText: { label: "Exportar texto…", scope: "document", keys: ["ctrl+shift+x"] },
  reload: { label: "Recarregar do disco", scope: "document", keys: ["f5"] },
  properties: { label: "Propriedades", scope: "document", keys: ["ctrl+d"] },

  closeTab: { label: "Fechar aba", scope: "document", keys: ["ctrl+w", "ctrl+f4"] },
  reopenTab: { label: "Reabrir aba fechada", scope: "app", keys: ["ctrl+shift+t"] },
  nextTab: { label: "Próxima aba", scope: "app", keys: ["ctrl+tab", "ctrl+pagedown"] },
  previousTab: { label: "Aba anterior", scope: "app", keys: ["ctrl+shift+tab", "ctrl+pageup"] },
  // Com Ctrl, os números já são do zoom, como nos outros leitores de PDF.
  goToTab: {
    label: "Ir para a aba de número",
    scope: "app",
    keys: ["alt+1", "alt+2", "alt+3", "alt+4", "alt+5", "alt+6", "alt+7", "alt+8"],
  },
  lastTab: { label: "Ir para a última aba", scope: "app", keys: ["alt+9"] },
  moveTabLeft: {
    label: "Mover a aba para a esquerda",
    scope: "document",
    keys: ["ctrl+shift+pageup"],
  },
  moveTabRight: {
    label: "Mover a aba para a direita",
    scope: "document",
    keys: ["ctrl+shift+pagedown"],
  },

  goToPage: { label: "Ir para a página", scope: "document", keys: ["ctrl+g"] },
  back: { label: "Voltar", scope: "document", keys: ["alt+arrowleft", "browserback"] },
  forward: { label: "Avançar", scope: "document", keys: ["alt+arrowright", "browserforward"] },
  bookmark: { label: "Marcar esta página", scope: "document", keys: ["ctrl+b"] },
  nextPage: { label: "Próxima página", scope: "reading", keys: ["n", "j"] },
  previousPage: { label: "Página anterior", scope: "reading", keys: ["p", "k"] },
  firstPage: { label: "Primeira página", scope: "reading", keys: ["home", "ctrl+home"] },
  lastPage: { label: "Última página", scope: "reading", keys: ["end", "ctrl+end"] },
  pageDown: { label: "Descer uma tela", scope: "reading", keys: ["pagedown", "space"] },
  pageUp: { label: "Subir uma tela", scope: "reading", keys: ["pageup", "shift+space"] },
  scrollDown: { label: "Rolar para baixo", scope: "reading", keys: ["arrowdown"] },
  scrollUp: { label: "Rolar para cima", scope: "reading", keys: ["arrowup"] },
  scrollRight: { label: "Rolar para a direita", scope: "reading", keys: ["arrowright"] },
  scrollLeft: { label: "Rolar para a esquerda", scope: "reading", keys: ["arrowleft"] },

  selectAll: { label: "Selecionar tudo", scope: "reading", keys: ["ctrl+a"] },
  copyRegion: { label: "Copiar região", scope: "document", keys: ["ctrl+shift+c"] },
  selectTool: { label: "Selecionar texto", scope: "reading", keys: ["v"] },
  handTool: { label: "Mão", scope: "reading", keys: ["h"] },
  annotate: { label: "Anotar", scope: "document", keys: ["ctrl+e"] },
  highlight: { label: "Realçar", scope: "document", keys: ["ctrl+h"] },
  undo: { label: "Desfazer", scope: "reading", keys: ["ctrl+z"] },
  redo: { label: "Refazer", scope: "reading", keys: ["ctrl+y", "ctrl+shift+z"] },
  find: { label: "Buscar no documento", scope: "document", keys: ["ctrl+f"] },
  findNext: { label: "Próxima ocorrência", scope: "document", keys: ["f3"] },
  findPrevious: { label: "Ocorrência anterior", scope: "document", keys: ["shift+f3"] },

  zoomIn: { label: "Aumentar zoom", scope: "document", keys: ["ctrl++", "ctrl+=", "ctrl+shift++"] },
  zoomOut: { label: "Diminuir zoom", scope: "document", keys: ["ctrl+-"] },
  fitPage: { label: "Página inteira", scope: "document", keys: ["ctrl+0"] },
  actualSize: { label: "Tamanho real", scope: "document", keys: ["ctrl+1"] },
  fitWidth: { label: "Ajustar à largura", scope: "document", keys: ["ctrl+2"] },
  zoomArea: { label: "Zoom por área", scope: "reading", keys: ["z"] },
  rotateRight: { label: "Girar à direita", scope: "document", keys: ["ctrl+r"] },
  rotateLeft: { label: "Girar à esquerda", scope: "document", keys: ["ctrl+shift+r"] },
  nightMode: { label: "Leitura noturna", scope: "document", keys: ["ctrl+shift+n"] },

  split: { label: "Dividir a tela", scope: "document", keys: ["ctrl+shift+d"] },
  scrollTogether: { label: "Rolar juntos", scope: "document", keys: ["ctrl+shift+l"] },
  sidebar: { label: "Painel lateral", scope: "document", keys: ["f4"] },
  attachments: { label: "Anexos do documento", scope: "document", keys: ["ctrl+shift+a"] },
  nextArea: { label: "Próxima área da janela", scope: "app", keys: ["f6"] },
  previousArea: { label: "Área anterior da janela", scope: "app", keys: ["shift+f6"] },
  fullscreen: { label: "Tela cheia", scope: "app", keys: ["f11"] },
  presentation: { label: "Apresentação", scope: "document", keys: ["ctrl+l"] },
  settings: { label: "Configurações…", scope: "app", keys: ["ctrl+,"] },
  shortcuts: { label: "Atalhos de teclado", scope: "app", keys: ["f1", "?"] },
} as const satisfies Record<string, CommandSpec>;

export type CommandId = keyof typeof COMMANDS;

/** Os comandos de um escopo: é o que obriga o app a implementar cada linha da tabela. */
export type CommandsOf<S extends CommandScope> = {
  [K in CommandId]: (typeof COMMANDS)[K]["scope"] extends S ? K : never;
}[CommandId];

/**
 * As teclas do próprio navegador que o app cala: recarregar a página trocaria a sessão inteira
 * por uma vazia. O F5 sozinho é do app, e recarrega o documento.
 */
export const BLOCKED_KEYS: ReadonlySet<string> = new Set([
  "ctrl+f5",
  "shift+f5",
  "ctrl+shift+f5",
  "browserrefresh",
]);

const BY_COMBO = new Map<string, CommandId>(
  (Object.keys(COMMANDS) as CommandId[]).flatMap((id) =>
    COMMANDS[id].keys.map((combo): [string, CommandId] => [combo, id]),
  ),
);

/** O comando da combinação, se houver. */
export function commandOf(combo: string): CommandId | undefined {
  return BY_COMBO.get(combo);
}

export function isCommandOf<S extends CommandScope>(
  id: CommandId,
  scope: S,
): id is Extract<CommandId, CommandsOf<S>> {
  return COMMANDS[id].scope === scope;
}

const KEY_NAMES: Record<string, string> = {
  ctrl: "Ctrl",
  alt: "Alt",
  shift: "Shift",
  escape: "Esc",
  tab: "Tab",
  space: "Espaço",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pagedown: "PageDown",
  arrowleft: "←",
  arrowright: "→",
  arrowup: "↑",
  arrowdown: "↓",
  "-": "−",
};

/** As teclas de uma combinação, na ordem. O `+` separa, e também é uma tecla. */
function keysOf(combo: string): string[] {
  const parts = combo.split("+").filter((part) => part !== "");
  return combo.endsWith("+") ? [...parts, "+"] : parts;
}

/** Como a combinação é escrita na interface: `Ctrl+Shift+A`, `Alt+←`, `Ctrl −`. */
export function comboText(combo: string): string {
  const keys = keysOf(combo);
  const names = keys.map((key) => KEY_NAMES[key] ?? key.toUpperCase());
  // `Ctrl++` não se lê; com sinal, a tecla vem depois de um espaço.
  const sign = keys.at(-1) === "+" || keys.at(-1) === "-";
  return sign ? `${names.slice(0, -1).join("+")} ${names.at(-1)}` : names.join("+");
}

/** O atalho que a interface mostra para o comando. */
export function shortcutText(id: CommandId): string {
  return comboText(COMMANDS[id].keys[0]);
}

/** O nome do comando para um botão, sem as reticências do menu. */
export function commandName(id: CommandId): string {
  return COMMANDS[id].label.replace(/…$/, "");
}

const ARIA_NAMES: Record<string, string> = {
  ctrl: "Control",
  alt: "Alt",
  shift: "Shift",
  arrowleft: "ArrowLeft",
  arrowright: "ArrowRight",
  escape: "Escape",
  "+": "Plus",
};

/** A combinação na forma do `aria-keyshortcuts`, que tem os nomes fixados pela especificação. */
export function ariaCombo(combo: string): string {
  return keysOf(combo)
    .map((key) => ARIA_NAMES[key] ?? key.toUpperCase())
    .join("+");
}

export function ariaShortcut(id: CommandId): string {
  return ariaCombo(COMMANDS[id].keys[0]);
}
