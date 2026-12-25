// O menu do botão direito, da tecla de menu e do Shift+F10. O do navegador nunca abre: ele
// traz "Atualizar", que descartaria as abas, e "Imprimir", que imprimiria a interface.
//
// Um ouvinte só, na janela, decide o menu pelo lugar clicado. Onde não há o que oferecer, o
// clique não faz nada.

import { askComment } from "./annotation-dialogs";
import { COLORS, chosenStyle } from "./annotation-style";
import type { AnnotationTarget } from "./annotation-target";
import { COMMANDS } from "./commands";
import type { DocumentView } from "./document-view";
import { isInternalLink } from "./page-link";
import { quotation, quotedPages } from "./quotation";
import { commandEntry, type MenuEntry, type MenuPoint, showMenu, toast } from "./ui";

/** O que o menu pede à casca. */
export interface ContextHost {
  activeView(): DocumentView | null;
  /** Os itens da aba do documento `id`. */
  tabEntries(id: number): MenuEntry[];
  /** Os itens da apresentação, que tem um menu só dela; `null` fora de uma. */
  presentationEntries(): MenuEntry[] | null;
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
    const menu = menuFor(target, pointer, host);
    if (menu.entries.length === 0) return;
    const focused =
      document.activeElement instanceof HTMLElement ? document.activeElement : document.body;
    showMenu(focused, menu.entries, { ...(pointer ?? besideFocus(target)), name: menu.name });
  });
}

interface ContextMenu {
  /** O que o leitor de tela diz ao abrir: de que são estas opções. */
  name: string;
  entries: MenuEntry[];
}

function menuFor(target: Element, pointer: MenuPoint | null, host: ContextHost): ContextMenu {
  const presentation = host.presentationEntries();
  if (presentation) return { name: "Opções da apresentação", entries: presentation };
  const field = textField(target);
  if (field) return { name: "Opções do campo", entries: fieldEntries(field) };
  const tab = target.closest<HTMLElement>(".tab[data-doc]");
  if (tab) return { name: "Opções da aba", entries: host.tabEntries(Number(tab.dataset.doc)) };

  const selected = selectionAt(pointer);
  const view = host.activeView();
  const attachment = target.closest<HTMLElement>(".attachment");
  if (view && attachment) {
    const entries = view.panel.entriesOf(Number(attachment.dataset.attachment));
    return { name: "Opções do anexo", entries };
  }
  const inPages = view?.state.loaded && target.closest(".viewer-container");
  if (selected !== "") {
    const more = inPages
      ? [
          ...quoteEntries(selected, view),
          ...searchEntries(selected, host),
          ...highlightEntries(view),
        ]
      : [];
    return { name: "Opções do trecho selecionado", entries: [copyEntry(true), ...more] };
  }
  if (!inPages) return { name: "", entries: [] };
  const point = pointer ?? besideFocus(target);
  const annotation = view.annotator.at(point.x, point.y);
  if (annotation && view.annotator.state.allowed) {
    return { name: "Opções da anotação", entries: annotationEntries(view, annotation) };
  }
  const link = target.closest("a[href]");
  if (link instanceof HTMLAnchorElement) {
    return { name: "Opções do link", entries: linkEntries(link) };
  }
  return { name: "Opções da página", entries: pageEntries(view) };
}

// ── Os itens ────────────────────────────────────────────────────────────────

// Copiar, recortar e colar são do navegador, e não comandos do app: por isso as teclas deles
// estão escritas aqui, e não na tabela de `commands.ts`.

function copyEntry(enabled: boolean): MenuEntry {
  return {
    label: "Copiar",
    icon: "copy",
    combo: "ctrl+c",
    disabled: !enabled,
    run: () => runEditing("copy"),
  };
}

/** O trecho com o arquivo e a página, para colar num parecer ou numa mensagem. */
function quoteEntries(selected: string, view: DocumentView): MenuEntry[] {
  const range = document.getSelection()?.getRangeAt(0);
  const pages = range ? quotedPages(range, view.root) : [];
  if (pages.length === 0) return [];
  const names = pages.map((page) => view.pageName(page));
  const text = quotation(selected, view.info.name, names);
  return [
    {
      label: "Copiar com referência",
      run: () => void copyText(text, "Trecho copiado com a referência."),
    },
  ];
}

function searchEntries(selected: string, host: ContextHost): MenuEntry[] {
  // A quebra de linha do trecho é da página, não do termo.
  const query = selected.replace(/\s+/g, " ").trim();
  return [
    {
      label: "Buscar no documento",
      icon: "search",
      disabled: query.length > MAX_QUERY,
      run: () => host.search(query),
    },
  ];
}

/** Realçar o trecho, na cor que se quiser; a usada por último é a do atalho. */
function highlightEntries({ annotator }: DocumentView): MenuEntry[] {
  if (!annotator.state.allowed || !annotator.hasTextSelection) return [];
  const last = chosenStyle("highlight").color;
  return [
    { separator: true },
    { heading: "Realçar" },
    ...COLORS.highlight.map(({ name, value }) => ({
      label: name,
      swatch: value,
      ...(value === last ? { combo: COMMANDS.highlight.keys[0] } : {}),
      run: () => void annotator.highlight(value),
    })),
  ];
}

function annotationEntries({ annotator }: DocumentView, target: AnnotationTarget): MenuEntry[] {
  const entries: MenuEntry[] = [
    {
      label: target.kind === "text" ? "Editar texto" : "Selecionar",
      icon: target.kind === "text" ? "text" : "cursor",
      run: () => void annotator.edit(target),
    },
    ...(target.kind === "text" ? [] : [commentEntry(annotator, target)]),
    { label: "Apagar", icon: "trash", run: () => void annotator.removeAt(target) },
  ];
  if (target.kind !== "highlight") return entries;
  return [
    ...entries,
    { separator: true },
    { heading: "Cor do realce" },
    ...COLORS.highlight.map(({ name, value }) => ({
      label: name,
      swatch: value,
      checked: target.color === value,
      run: () => void annotator.recolor(target, value),
    })),
  ];
}

function commentEntry(annotator: DocumentView["annotator"], target: AnnotationTarget): MenuEntry {
  return {
    label: target.comment === "" ? "Comentar…" : "Editar comentário…",
    icon: "comment",
    run: () =>
      void askComment(target.comment).then((text) => {
        if (text !== null && text !== target.comment) void annotator.comment(target, text);
      }),
  };
}

function linkEntries(link: HTMLAnchorElement): MenuEntry[] {
  // O clique passa pelo mesmo caminho do mouse: o endereço de fora vai ao Rust, que decide
  // se abre, e o destino interno é do pdf.js.
  const follow = (label: string): MenuEntry => ({
    label,
    icon: "arrow-up-right",
    run: () => link.click(),
  });
  if (isInternalLink(link)) return [follow("Ir para o destino")];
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
    commandEntry("selectAll", { run: () => view.selectAll() }),
    commandEntry("copyRegion", { icon: "copy-region", run: () => void view.copyRegion() }),
    { separator: true },
    commandEntry("fitWidth", {
      icon: "fit-width",
      checked: scale === "page-width",
      run: () => view.setScale("page-width"),
    }),
    commandEntry("fitPage", {
      icon: "fit-page",
      checked: scale === "page-fit",
      run: () => view.setScale("page-fit"),
    }),
    commandEntry("rotateRight", { icon: "rotate-cw", run: () => view.rotate(90) }),
    commandEntry("rotateLeft", { icon: "rotate-ccw", run: () => view.rotate(-90) }),
    { separator: true },
    commandEntry("annotate", {
      icon: "highlighter",
      kind: "toggle",
      checked: view.state.annotating,
      run: () => view.toggleAnnotations(),
    }),
    commandEntry("bookmark", {
      icon: "bookmark",
      kind: "toggle",
      checked: view.state.bookmarked,
      run: () => view.toggleBookmark(),
    }),
    commandEntry("print", { icon: "printer", run: () => void view.print() }),
    commandEntry("properties", { icon: "info", run: () => void view.properties() }),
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
      combo: "ctrl+x",
      disabled: !readable || !editable,
      run: () => runEditing("cut"),
    },
    copyEntry(readable),
    {
      label: "Colar",
      combo: "ctrl+v",
      disabled: !editable,
      run: () => void paste(field),
    },
    { separator: true },
    commandEntry("selectAll", { disabled: field.value === "", run: () => field.select() }),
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
