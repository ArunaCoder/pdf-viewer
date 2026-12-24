// Os componentes de interface compartilhados: botão, aviso, menu e diálogo modal — e o que os
// une: para onde vai o foco quando um deles sai da tela.

import { ariaShortcut, COMMANDS, type CommandId, commandName, shortcutText } from "./commands";
import { el, type Props } from "./dom";
import { type IconName, icon } from "./icons";

// ── Foco ────────────────────────────────────────────────────────────────────

let focusHome = (): void => undefined;

/** Registra para onde vai o foco quando o que o tinha some da tela: o documento ativo. */
export function setFocusHome(handler: () => void): void {
  focusHome = handler;
}

function topDialog(): HTMLDialogElement | null {
  return [...document.querySelectorAll<HTMLDialogElement>("dialog[open]")].at(-1) ?? null;
}

/** Leva o foco ao diálogo de cima ou, sem diálogo, ao documento. */
function sendFocusHome(): void {
  const dialog = topDialog();
  if (dialog) dialog.focus();
  else focusHome();
}

/** Se há um diálogo ou um menu por cima da janela: enquanto houver, as teclas são dele. */
export function hasLayer(): boolean {
  return openMenu !== null || topDialog() !== null;
}

// ── Botões ──────────────────────────────────────────────────────────────────

/** Quanto se espera antes de mostrar andamento: o que termina antes disso não pisca. */
const BUSY_DELAY_MS = 150;

export interface ButtonOptions {
  label?: string;
  icon?: IconName;
  title?: string;
  /** O comando que o botão aciona: dá o nome, a dica e o atalho. */
  command?: CommandId;
  variant?: "ghost" | "primary" | "soft" | "danger";
  size?: "sm" | "md";
  /**
   * O gesto. Se devolve uma promessa, o botão mostra o andamento e não aceita outro clique
   * até ela terminar.
   */
  onClick?: (event: MouseEvent) => unknown;
  attrs?: Record<string, string>;
  class?: string;
}

/** Um botão do design system; só ícone quando não há rótulo (e então `title` é o nome). */
export function button(options: ButtonOptions): HTMLButtonElement {
  const variant = options.variant ?? "ghost";
  const classes = ["btn", `btn-${variant}`, `btn-${options.size ?? "md"}`];
  if (options.label === undefined) classes.push("btn-icon");
  if (options.class) classes.push(options.class);
  const props: Props = { class: classes.join(" "), attrs: { type: "button" } };
  if (options.command) {
    const name = options.title ?? commandName(options.command);
    props.title = `${name} (${shortcutText(options.command)})`;
    props.attrs = { "aria-label": name, "aria-keyshortcuts": ariaShortcut(options.command) };
  } else if (options.title !== undefined) {
    props.title = options.title;
    props.attrs = { "aria-label": options.title };
  }
  props.attrs = { type: "button", ...props.attrs, ...options.attrs };
  const { onClick } = options;
  if (onClick) {
    props.on = {
      click: (event) => {
        if (node.getAttribute("aria-busy") === "true") return;
        const result = onClick(event);
        if (result instanceof Promise) showBusy(node, result);
      },
    };
  }
  const node = el("button", props, [
    options.icon ? icon(options.icon) : null,
    options.label !== undefined ? el("span", { text: options.label }) : null,
  ]);
  return node;
}

/** Marca o botão como ocupado até `work` terminar. A falha dela segue para quem a trata. */
function showBusy(node: HTMLButtonElement, work: Promise<unknown>): void {
  node.setAttribute("aria-busy", "true");
  const timer = window.setTimeout(() => node.classList.add("busy"), BUSY_DELAY_MS);
  void work.finally(() => {
    window.clearTimeout(timer);
    node.removeAttribute("aria-busy");
    node.classList.remove("busy");
  });
}

// ── Avisos ──────────────────────────────────────────────────────────────────

export type ToastKind = "info" | "success" | "error" | "warning";

export interface ToastAction {
  label: string;
  run: () => void;
}

const TOAST_ICONS: Record<ToastKind, IconName> = {
  info: "info",
  success: "check",
  error: "alert",
  warning: "shield-alert",
};

const TOAST_MS = 5500;
/** Aviso com botão dá tempo de chegar até o botão. */
const TOAST_ACTION_MS = 10_000;
const TOAST_LEAVE_MS = 220;
/** Acima disso, os mais antigos saem: a pilha não pode cobrir o documento. */
const MAX_TOASTS = 4;
/** Quanto um trabalho corre antes de a tela falar dele. */
const PROGRESS_DELAY_MS = 400;

interface ToastStack {
  root: HTMLElement;
  /** Duas regiões vivas: a falha interrompe o leitor de tela; o resto espera a vez. */
  status: HTMLElement;
  alert: HTMLElement;
}

let toastStack: ToastStack | null = null;

function toastList(role: "status" | "alert"): HTMLElement {
  return el("div", { class: "toast-list", attrs: { role, "aria-atomic": "false" } });
}

/**
 * A pilha de avisos, à frente do que estiver aberto. Um diálogo modal deixa inerte tudo o
 * que não está dentro dele, e por isso a pilha se muda para o diálogo de cima, e volta.
 */
function placeToasts(): ToastStack {
  if (!toastStack) {
    const status = toastList("status");
    const alert = toastList("alert");
    const root = el("div", { class: "toast-stack", attrs: { popover: "manual" } }, [alert, status]);
    toastStack = { root, status, alert };
    clearance.observe(root);
    window.addEventListener("resize", dockToasts);
  }
  const { root } = toastStack;
  const host = topDialog() ?? document.body;
  if (root.parentElement !== host) {
    root.classList.remove("docked");
    root.popover = "manual";
    host.append(root);
    root.showPopover();
  }
  return toastStack;
}

/** Os avisos e o diálogo mudam de tamanho, e o que não se tocava passa a se tocar. */
const clearance = new ResizeObserver(() => dockToasts());

/**
 * Na janela pequena, o canto dos avisos cai sobre o diálogo, e eles esconderiam os botões
 * dele: ali a pilha vira uma faixa do próprio diálogo, acima do rodapé, até ele fechar.
 */
function dockToasts(): void {
  const dialog = topDialog();
  const footer = dialog?.querySelector(":scope > .modal-footer");
  if (!dialog || !footer || !toastStack) return;
  const { root } = toastStack;
  if (root.parentElement !== dialog || root.classList.contains("docked")) return;
  const notes = root.getBoundingClientRect();
  const box = dialog.getBoundingClientRect();
  if (notes.height === 0 || notes.left >= box.right || notes.top >= box.bottom) return;
  root.popover = null;
  root.classList.add("docked");
  footer.before(root);
}

/**
 * Cria a pilha antes do primeiro aviso: o leitor de tela só anuncia o que entra numa região
 * que ele já conhecia.
 */
export function mountToasts(): void {
  placeToasts();
}

/**
 * Uma notificação no canto da tela. Passa sozinha, menos a de erro, que espera ser fechada;
 * com o mouse ou o foco nela, o tempo para. Devolve como tirá-la antes, quando ela perde o
 * sentido.
 *
 * Com `refused`, a notificação é uma pergunta: espera a resposta, e fechá-la é responder não.
 */
export function toast(
  kind: ToastKind,
  message: string,
  action?: ToastAction,
  question?: { refused: () => void },
): () => void {
  const { root, status, alert } = placeToasts();
  for (const other of root.querySelectorAll<HTMLElement>(".toast")) {
    // O mesmo aviso de novo não diz nada de novo: toma o lugar do que já estava lá.
    if (other.dataset.message === `${kind}:${message}`) other.remove();
  }
  const item = el("div", {
    class: `toast toast-${kind}`,
    dataset: { message: `${kind}:${message}` },
  });
  let timer = 0;
  const dismiss = (): void => {
    window.clearTimeout(timer);
    if (item.contains(document.activeElement)) sendFocusHome();
    item.classList.add("leaving");
    window.setTimeout(() => item.remove(), TOAST_LEAVE_MS);
  };
  const start = (): void => {
    window.clearTimeout(timer);
    if (kind === "error" || question) return;
    timer = window.setTimeout(dismiss, action ? TOAST_ACTION_MS : TOAST_MS);
  };
  const pause = (): void => window.clearTimeout(timer);
  for (const type of ["pointerenter", "focusin"]) item.addEventListener(type, pause);
  for (const type of ["pointerleave", "focusout"]) item.addEventListener(type, start);
  item.append(
    el("span", { class: "toast-icon" }, [icon(TOAST_ICONS[kind], 16)]),
    el("span", { class: "toast-text", text: message }),
  );
  if (action) {
    item.append(
      button({
        label: action.label,
        variant: "soft",
        size: "sm",
        onClick: () => {
          dismiss();
          action.run();
        },
      }),
    );
  }
  item.append(
    button({
      icon: "x",
      title: "Fechar aviso",
      size: "sm",
      onClick: () => {
        dismiss();
        question?.refused();
      },
    }),
  );
  (kind === "error" ? alert : status).append(item);
  dropOldest(root);
  start();
  return dismiss;
}

/** Mantém a pilha no limite, tirando primeiro o que não é erro. */
function dropOldest(root: HTMLElement): void {
  const items = [...root.querySelectorAll<HTMLElement>(".toast:not(.leaving, .toast-progress)")];
  const passing = items.filter((item) => !item.classList.contains("toast-error"));
  const excess = items.length - MAX_TOASTS;
  if (excess <= 0) return;
  const order = [...passing.slice(0, -1), ...items.filter((item) => !passing.includes(item))];
  for (const item of order.slice(0, excess)) item.remove();
}

/** Um trabalho em andamento, na pilha de avisos. */
export interface Progress {
  update: (message: string) => void;
  end: () => void;
}

/** Mostra `message` até `end`, se o trabalho passar de um instante. */
export function showProgress(message: string): Progress {
  const text = el("span", { class: "toast-text", text: message });
  const note = el("div", { class: "toast toast-progress" }, [
    el("span", { class: "toast-icon" }, [el("span", { class: "spinner" })]),
    text,
  ]);
  const timer = window.setTimeout(() => placeToasts().status.append(note), PROGRESS_DELAY_MS);
  return {
    update: (next) => {
      // Reescrito igual, o leitor de tela o leria de novo.
      if (text.textContent !== next) text.textContent = next;
    },
    end: () => {
      window.clearTimeout(timer);
      note.remove();
    },
  };
}

/** Mostra `message` enquanto `work` corre, quando ele passa de um instante. */
export async function withProgress<T>(message: string, work: Promise<T>): Promise<T> {
  const progress = showProgress(message);
  try {
    return await work;
  } finally {
    progress.end();
  }
}

// ── Menu suspenso ───────────────────────────────────────────────────────────

export type MenuEntry =
  | {
      label: string;
      icon?: IconName;
      /** Uma cor no lugar do ícone, quando o item é escolhê-la. */
      swatch?: string;
      shortcut?: string;
      checked?: boolean;
      /** `choice`: uma entre várias; `toggle`: liga e desliga sozinha. */
      kind?: "choice" | "toggle";
      disabled?: boolean;
      run: () => void;
    }
  | { separator: true }
  | { heading: string };

export type MenuAction = Extract<MenuEntry, { run: () => void }>;

/** A linha de menu de um comando: o nome e o atalho vêm da tabela. */
export function commandEntry(
  command: CommandId,
  options: Omit<MenuAction, "label" | "shortcut"> & { label?: string },
): MenuAction {
  return { label: COMMANDS[command].label, shortcut: shortcutText(command), ...options };
}

/** Um ponto da janela, em pixels. */
export interface MenuPoint {
  x: number;
  y: number;
}

interface OpenMenu {
  /** O botão que o abriu; `null` no menu aberto num ponto, que não é de botão nenhum. */
  owner: HTMLElement | null;
  close: () => void;
}

let openMenu: OpenMenu | null = null;

/** Quanto se espera a próxima letra antes de recomeçar a busca pela inicial. */
const TYPEAHEAD_MS = 600;
const MENU_GAP = 6;
const MENU_MARGIN = 8;

export function closeMenu(): void {
  openMenu?.close();
}

/**
 * Abre um menu ancorado em `anchor`, ou fecha o que ele já tinha aberto. Fecha no clique
 * fora, no Esc, no Tab e na escolha. O foco volta à âncora; se a escolha foi com o mouse, ao
 * documento, que é onde a pessoa estava lendo.
 *
 * Com `at`, o menu abre nesse ponto, sempre, e `anchor` é só quem tinha o foco: ele o recebe
 * de volta antes de o item agir, porque copiar e colar valem para quem está com o foco.
 */
export function showMenu(anchor: HTMLElement, entries: MenuEntry[], at?: MenuPoint): void {
  const reopened = !at && openMenu?.owner === anchor;
  closeMenu();
  if (reopened) return;
  const name = at ? "Opções" : (anchor.getAttribute("aria-label") ?? anchor.textContent ?? "");
  const menu = el("div", {
    class: "menu",
    attrs: { role: "menu", tabindex: "-1", "aria-label": name },
  });
  const close = (): void => {
    menu.remove();
    if (!at) anchor.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", onPointer, true);
    document.removeEventListener("keydown", onKey, true);
    window.removeEventListener("resize", close);
    openMenu = null;
  };
  const onPointer = (event: PointerEvent): void => {
    const target = event.target as Node;
    if (menu.contains(target)) return;
    // O clique na própria âncora chega a `showMenu`, que sabe que era para fechar.
    if (at || !anchor.contains(target)) close();
  };
  const navigate = menuKeys(menu);
  const onKey = (event: KeyboardEvent): void => {
    if (event.key === "Escape" || event.key === "Tab") {
      close();
      anchor.focus({ preventScroll: true });
      // O Tab segue adiante, a partir da âncora; o Esc termina aqui, e não fecha também o
      // diálogo em que o menu estava.
      if (event.key === "Tab") return;
    } else if (event.key === "Enter" || event.key === " ") return;
    else navigate(event);
    // Aberto, o menu é dono do teclado, como os do sistema: o que não anda nele não chega ao
    // app nem ao navegador, em que Ctrl+A selecionaria a interface.
    event.preventDefault();
    event.stopPropagation();
  };
  const choose = (entry: MenuAction, event: MouseEvent): void => {
    close();
    if (event.detail > 0 && !at) sendFocusHome();
    else anchor.focus({ preventScroll: true });
    entry.run();
  };
  menu.append(...menuGroups(entries, choose));
  // Dentro de um diálogo modal, o que está fora dele não aparece nem recebe clique.
  (anchor.closest("dialog") ?? document.body).append(menu);
  if (at) {
    placeAt(menu, at);
  } else {
    placeBelow(menu, anchor);
    anchor.setAttribute("aria-expanded", "true");
  }
  document.addEventListener("pointerdown", onPointer, true);
  document.addEventListener("keydown", onKey, true);
  window.addEventListener("resize", close);
  openMenu = { owner: at ? null : anchor, close };
  (startingItem(menu) ?? menu).focus();
}

/** O primeiro item; no menu que é uma lista de opções, a que está valendo. */
function startingItem(menu: HTMLElement): HTMLElement | undefined {
  const items = menuItems(menu);
  const [first] = items;
  if (first?.getAttribute("role") !== "menuitemradio") return first;
  return items.find((item) => item.getAttribute("aria-checked") === "true") ?? first;
}

function menuItems(menu: HTMLElement): HTMLButtonElement[] {
  return [...menu.querySelectorAll<HTMLButtonElement>(".menu-item:not(:disabled)")];
}

/** O teclado que anda no menu. */
function menuKeys(menu: HTMLElement): (event: KeyboardEvent) => void {
  let typed = "";
  let timer = 0;
  const focusAt = (index: number): void => {
    const items = menuItems(menu);
    items[(index + items.length) % items.length]?.focus();
  };
  const typeahead = (letter: string): void => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      typed = "";
    }, TYPEAHEAD_MS);
    typed += letter;
    const items = menuItems(menu);
    const labels = items.map((item) => plain(item.querySelector(".menu-label")?.textContent ?? ""));
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    items[typeaheadIndex(labels, current, plain(typed))]?.focus();
  };
  return (event) => {
    const current = menuItems(menu).indexOf(document.activeElement as HTMLButtonElement);
    switch (event.key) {
      case "ArrowDown":
        focusAt(current + 1);
        break;
      case "ArrowUp":
        focusAt(current < 0 ? -1 : current - 1);
        break;
      case "Home":
      case "PageUp":
        focusAt(0);
        break;
      case "End":
      case "PageDown":
        focusAt(-1);
        break;
      default:
        if (event.key.length !== 1 || event.ctrlKey || event.altKey || event.metaKey) break;
        typeahead(event.key);
    }
  };
}

/** Sem acento e em minúsculas: "p" acha "Página". */
function plain(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/**
 * O item que o texto digitado escolhe, a partir de `current`: o próximo que começa com ele.
 * Repetir a mesma letra anda entre os que começam com ela. `-1` quando nenhum começa.
 */
export function typeaheadIndex(labels: string[], current: number, typed: string): number {
  const repeated = typed.length > 1 && [...typed].every((letter) => letter === typed[0]);
  const query = repeated ? (typed[0] ?? "") : typed;
  // Com uma letra, o próximo; com a palavra crescendo, o atual ainda serve.
  const from = query.length === 1 ? current + 1 : Math.max(current, 0);
  const order = labels.map((_, offset) => (from + offset) % labels.length);
  return order.find((index) => labels[index]?.startsWith(query)) ?? -1;
}

type Choose = (entry: MenuAction, event: MouseEvent) => void;

/** As linhas do menu; o que vem depois de um título, até o separador, é o grupo dele. */
function menuGroups(entries: MenuEntry[], choose: Choose): HTMLElement[] {
  const rows: HTMLElement[] = [];
  let group: HTMLElement | null = null;
  for (const entry of entries) {
    if ("separator" in entry) {
      group = null;
      rows.push(el("div", { class: "menu-separator", attrs: { role: "separator" } }));
    } else if ("heading" in entry) {
      group = el("div", { attrs: { role: "group", "aria-label": entry.heading } }, [
        el("div", {
          class: "menu-heading",
          text: entry.heading,
          attrs: { "aria-hidden": "true" },
        }),
      ]);
      rows.push(group);
    } else {
      const item = menuItem(entry, choose);
      if (group) group.append(item);
      else rows.push(item);
    }
  }
  return rows;
}

function menuMark({ icon: name, swatch }: MenuAction): Element {
  if (name) return icon(name, 16);
  const mark = el("span", { class: swatch === undefined ? "menu-gap" : "menu-swatch" });
  if (swatch !== undefined) mark.style.setProperty("--swatch", swatch);
  return mark;
}

function menuItem(entry: MenuAction, choose: Choose): HTMLButtonElement {
  const attrs: Record<string, string> = { type: "button", role: "menuitem", tabindex: "-1" };
  if (entry.checked !== undefined) {
    attrs.role = entry.kind === "toggle" ? "menuitemcheckbox" : "menuitemradio";
    attrs["aria-checked"] = String(entry.checked);
  }
  if (entry.disabled) attrs.disabled = "";
  return el(
    "button",
    {
      class: entry.checked ? "menu-item checked" : "menu-item",
      attrs,
      on: { click: (event) => choose(entry, event) },
    },
    [
      el("span", { class: "menu-check" }, [entry.checked ? icon("check", 15) : null]),
      menuMark(entry),
      el("span", { class: "menu-label", text: entry.label }),
      entry.shortcut ? el("kbd", { class: "menu-shortcut", text: entry.shortcut }) : null,
    ],
  );
}

/** Posiciona `menu` abaixo de `anchor`, alinhado à direita dele e dentro da janela. */
function placeBelow(menu: HTMLElement, anchor: HTMLElement): void {
  const rect = anchor.getBoundingClientRect();
  const top = rect.bottom + MENU_GAP;
  menu.style.maxHeight = `${Math.max(0, window.innerHeight - top - MENU_MARGIN)}px`;
  const width = menu.offsetWidth;
  const right = window.innerWidth - width - MENU_MARGIN;
  menu.style.left = `${Math.max(MENU_MARGIN, Math.min(rect.right - width, right))}px`;
  menu.style.top = `${top}px`;
}

/** Posiciona `menu` com o canto em `at`, virando para cima ou para a esquerda se não couber. */
function placeAt(menu: HTMLElement, at: MenuPoint): void {
  menu.style.maxHeight = `${window.innerHeight - 2 * MENU_MARGIN}px`;
  const { offsetWidth: width, offsetHeight: height } = menu;
  const left = Math.min(at.x, window.innerWidth - width - MENU_MARGIN);
  const below = at.y + height <= window.innerHeight - MENU_MARGIN;
  menu.style.left = `${Math.max(MENU_MARGIN, left)}px`;
  menu.style.top = `${Math.max(MENU_MARGIN, below ? at.y : at.y - height)}px`;
  menu.style.transformOrigin = "top left";
}

// ── Diálogo modal ───────────────────────────────────────────────────────────

export interface Modal {
  dialog: HTMLDialogElement;
  body: HTMLElement;
  footer: HTMLElement;
  close: () => void;
  closed: Promise<void>;
}

let modalCount = 0;

/**
 * Um `<dialog>` modal nativo: o navegador prende o foco, fecha só o de cima no Esc e devolve
 * o foco a quem abriu. O diálogo some do DOM ao fechar, e `closed` resolve nesse momento.
 */
export function modal(options: {
  title: string;
  icon?: IconName;
  subtitle?: string;
  size?: "sm" | "md" | "lg";
  /** Se o clique fora da caixa fecha; não, quando fechar custa algo a quem usa. */
  dismissible?: boolean;
  /** Entra sem animação: é a continuação do diálogo que acabou de sair. */
  instant?: boolean;
}): Modal {
  modalCount += 1;
  const titleId = `modal-title-${modalCount}`;
  const body = el("div", { class: "modal-body" });
  const footer = el("div", { class: "modal-footer" });
  const dialog = el("dialog", {
    class: `modal modal-${options.size ?? "md"}${options.instant ? " instant" : ""}`,
    attrs: { "aria-labelledby": titleId, tabindex: "-1" },
  });
  const close = (): void => dialog.close();
  dialog.append(
    el("header", { class: "modal-header" }, [
      options.icon ? el("span", { class: "modal-icon" }, [icon(options.icon, 20)]) : null,
      el("div", { class: "modal-titles" }, [
        el("h2", {
          class: "modal-title",
          text: options.title,
          title: options.title,
          attrs: { id: titleId },
        }),
        options.subtitle !== undefined
          ? el("p", { class: "modal-subtitle", text: options.subtitle, title: options.subtitle })
          : null,
      ]),
      button({ icon: "x", title: "Fechar", onClick: close }),
    ]),
    body,
    footer,
  );
  if (options.dismissible !== false) closeOnBackdrop(dialog, close);
  const closed = new Promise<void>((resolve) => {
    dialog.addEventListener("close", () => {
      clearance.unobserve(dialog);
      dialog.remove();
      placeToasts();
      // Quem abriu o diálogo pode não estar mais na tela para receber o foco de volta.
      if (document.activeElement === document.body) sendFocusHome();
      resolve();
    });
  });
  closeMenu();
  document.body.append(dialog);
  dialog.showModal();
  // No diálogo, e não no primeiro botão: o leitor de tela lê o título, e a tecla que abriu,
  // se ainda estiver apertada, não aciona nada.
  dialog.focus();
  placeToasts();
  clearance.observe(dialog);
  return { dialog, body, footer, close, closed };
}

/**
 * Fecha no clique que começa e termina no fundo. Quem seleciona um texto e solta o botão do
 * mouse fora da caixa, ou dá um duplo clique que abriu o diálogo no meio, não pediu isso.
 */
function closeOnBackdrop(dialog: HTMLDialogElement, close: () => void): void {
  let pressedOutside = false;
  dialog.addEventListener("pointerdown", (event) => {
    pressedOutside = event.target === dialog;
  });
  dialog.addEventListener("click", (event) => {
    if (pressedOutside && event.target === dialog && event.detail <= 1) close();
  });
}
