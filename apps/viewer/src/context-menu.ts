// O menu do botão direito, da tecla de menu e do Shift+F10. O do navegador nunca abre: ele
// traz "Atualizar", que descartaria as abas, e "Imprimir", que imprimiria a interface.
//
// Um ouvinte só, na janela, decide o menu pelo lugar clicado. Onde não há o que oferecer, o
// clique não faz nada.

import type { DocumentView } from "./document-view";
import { type MenuEntry, type MenuPoint, showMenu, toast } from "./ui";

/** O que o menu pede à casca. */
export interface ContextHost {
  activeView(): DocumentView | null;
  /** Os itens da aba do documento `id`. */
  tabEntries(id: number): MenuEntry[];
  search(text: string): void;
}

/** Os `<input>` em que se digita; nos outros, "Colar" não faz sentido. */
const TEXT_INPUTS = new Set(["email", "number", "password", "search", "tel", "text", "url"]);

/** Acima disto, em letras, o trecho não é um termo de busca. */
const MAX_QUERY = 300;

export function installContextMenu(host: ContextHost): void {
  window.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    const target = event.target;
    if (!(target instanceof Element) || target.closest(".menu")) return;
    const byMouse = event.button === 2;
    const pointer = byMouse ? { x: event.clientX, y: event.clientY } : null;
    const entries = entriesFor(target, pointer, host);
    if (entries.length === 0) return;
    const focused =
      document.activeElement instanceof HTMLElement ? document.activeElement : document.body;
    showMenu(
      focused,
      entries.map((entry) => returningFocus(entry, focused)),
      pointer ?? besideFocus(target),
    );
  });
}

function entriesFor(target: Element, pointer: MenuPoint | null, host: ContextHost): MenuEntry[] {
  const field = textField(target);
  if (field) return fieldEntries(field);
  const tab = target.closest<HTMLElement>(".tab[data-doc]");
  if (tab) return host.tabEntries(Number(tab.dataset.doc));

  const selected = selectionAt(pointer);
  const view = host.activeView();
  if (!view?.state.loaded || !target.closest(".viewer-container")) {
    return selected === "" ? [] : [copyEntry(true)];
  }
  if (selected !== "") return selectionEntries(selected, host);
  const link = target.closest("a[href]");
  if (link instanceof HTMLAnchorElement) return linkEntries(link);
  return pageEntries(view);
}

/** O item devolve o foco a quem o tinha antes de agir: copiar e colar valem para o foco. */
function returningFocus(entry: MenuEntry, focused: HTMLElement): MenuEntry {
  if (!("run" in entry)) return entry;
  return {
    ...entry,
    run: () => {
      focused.focus({ preventScroll: true });
      entry.run();
    },
  };
}

// ── Os itens ────────────────────────────────────────────────────────────────

function copyEntry(enabled: boolean): MenuEntry {
  return {
    label: "Copiar",
    icon: "copy",
    shortcut: "Ctrl+C",
    disabled: !enabled,
    run: () => runEditing("copy"),
  };
}

function selectionEntries(selected: string, host: ContextHost): MenuEntry[] {
  // A quebra de linha do trecho é da página, não do termo.
  const query = selected.replace(/\s+/g, " ").trim();
  return [
    copyEntry(true),
    {
      label: "Buscar no documento",
      icon: "search",
      disabled: query.length > MAX_QUERY,
      run: () => host.search(query),
    },
  ];
}

function linkEntries(link: HTMLAnchorElement): MenuEntry[] {
  // O clique passa pelo mesmo caminho do mouse: o endereço de fora vai ao Rust, que decide
  // se abre, e o destino interno é do pdf.js.
  const follow = (label: string): MenuEntry => ({
    label,
    icon: "arrow-up-right",
    run: () => link.click(),
  });
  if (link.origin === window.location.origin) return [follow("Ir para o destino")];
  const address = link.protocol === "mailto:" ? link.pathname : link.href;
  return [
    follow("Abrir link"),
    {
      label: "Copiar endereço",
      icon: "copy",
      run: () => void copyText(address, "Endereço copiado."),
    },
  ];
}

function pageEntries(view: DocumentView): MenuEntry[] {
  const scale = view.state.scaleValue;
  return [
    copyEntry(selectedText() !== ""),
    { label: "Selecionar tudo", shortcut: "Ctrl+A", run: () => view.selectAll() },
    { separator: true },
    {
      label: "Ajustar à largura",
      icon: "fit-width",
      checked: scale === "page-width",
      run: () => view.setScale("page-width"),
    },
    {
      label: "Página inteira",
      icon: "fit-page",
      checked: scale === "page-fit",
      run: () => view.setScale("page-fit"),
    },
    {
      label: "Girar à direita",
      icon: "rotate-cw",
      shortcut: "Ctrl+R",
      run: () => view.rotate(90),
    },
    {
      label: "Girar à esquerda",
      icon: "rotate-ccw",
      shortcut: "Ctrl+Shift+R",
      run: () => view.rotate(-90),
    },
    { separator: true },
    {
      label: "Imprimir…",
      icon: "printer",
      shortcut: "Ctrl+P",
      run: () => void view.print(),
    },
    {
      label: "Propriedades",
      icon: "info",
      shortcut: "Ctrl+D",
      run: () => void view.properties(),
    },
  ];
}

type TextField = HTMLInputElement | HTMLTextAreaElement;

function textField(target: Element): TextField | null {
  if (target instanceof HTMLTextAreaElement) return target;
  return target instanceof HTMLInputElement && TEXT_INPUTS.has(target.type) ? target : null;
}

function fieldEntries(field: TextField): MenuEntry[] {
  const selected = field.selectionStart !== field.selectionEnd;
  // O navegador não copia o que se digitou num campo de senha.
  const readable = selected && field.type !== "password";
  const editable = !field.readOnly && !field.disabled;
  return [
    {
      label: "Recortar",
      shortcut: "Ctrl+X",
      disabled: !readable || !editable,
      run: () => runEditing("cut"),
    },
    copyEntry(readable),
    {
      label: "Colar",
      shortcut: "Ctrl+V",
      disabled: !editable,
      run: () => void paste(field),
    },
    { separator: true },
    {
      label: "Selecionar tudo",
      shortcut: "Ctrl+A",
      disabled: field.value === "",
      run: () => field.select(),
    },
  ];
}

// ── A área de transferência ─────────────────────────────────────────────────

/**
 * O comando de edição do navegador, o mesmo do atalho: é ele que dispara o evento `copy`, em
 * que o pdf.js conserta o texto da página, e que entra no desfazer do campo.
 */
function runEditing(command: "copy" | "cut"): void {
  if (!document.execCommand(command)) toast("error", "Não foi possível copiar.");
}

/** Copia `text` e confirma com `done`. */
export async function copyText(text: string, done: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast("success", done);
  } catch {
    toast("error", "Não foi possível copiar.");
  }
}

async function paste(field: TextField): Promise<void> {
  let text: string;
  try {
    text = await navigator.clipboard.readText();
  } catch {
    toast("warning", "O acesso à área de transferência foi negado. Para colar, use Ctrl+V.");
    return;
  }
  field.focus();
  document.execCommand("insertText", false, text);
}

// ── Seleção e posição ───────────────────────────────────────────────────────

function selectedText(): string {
  return document.getSelection()?.toString() ?? "";
}

/** O texto selecionado sob o ponteiro; pelo teclado, sem ponteiro, o que estiver selecionado. */
function selectionAt(pointer: MenuPoint | null): string {
  const selection = document.getSelection();
  if (!selection || selection.rangeCount === 0) return "";
  if (pointer === null) return selection.toString();
  const { x, y } = pointer;
  const inside = [...selection.getRangeAt(0).getClientRects()].some(
    (rect) => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom,
  );
  return inside ? selection.toString() : "";
}

/** Onde o menu do teclado abre: sob o texto selecionado, ou junto de quem tem o foco. */
function besideFocus(target: Element): MenuPoint {
  const selection = document.getSelection();
  if (selection && !selection.isCollapsed && textField(target) === null) {
    const rect = selection.getRangeAt(0).getBoundingClientRect();
    return { x: rect.left, y: rect.bottom };
  }
  const rect = target.getBoundingClientRect();
  // Um elemento alto, como a área do documento, não leva o menu para o pé da janela.
  return { x: rect.left + 8, y: Math.min(rect.bottom, rect.top + 48) };
}
