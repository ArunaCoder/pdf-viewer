// A tela cheia e a apresentação. Na tela cheia a barra e os painéis saem da frente, e a barra
// volta com o mouse no alto da janela ou com o teclado — isso é do estilo (`full-screen.css`).
// Na apresentação só há a página, uma por vez. Quem liga as duas é sempre a pessoa: o pedido
// que um PDF faça disso não chega aqui.

import { getCurrentWindow } from "@tauri-apps/api/window";

import { BLOCKED_KEYS, commandOf, isCommandOf } from "./commands";
import type { DocumentView, ViewState } from "./document-view";
import { el } from "./dom";
import { formatZoom } from "./format";
import { icon } from "./icons";
import { presentationAction } from "./presentation-keys";
import { focusOwnsKey } from "./reading-keys";
import { isTypingTarget } from "./typing-target";
import { button, commandEntry, hasLayer, type MenuEntry, toast } from "./ui";

export interface ScreenHost {
  views(): readonly DocumentView[];
  active(): DocumentView | null;
  /** A tela ficou cheia, e é de um documento só, ou deixou de estar. */
  turned(): void;
}

type Mode = "full" | "presentation" | "window";

/** Quanto a página e o zoom ficam à vista depois de mudarem, em ms. */
const GLANCE_MS = 1800;
/** Quanto fica a frase que diz como sair, em ms. */
const HINT_MS = 4500;
/** Quanto o ponteiro fica parado na apresentação antes de sumir, em ms. */
const IDLE_MS = 2500;
/** Quanto a janela fica parada, depois de mudar de tamanho, antes de se conferir como está. */
const FOLLOW_MS = 200;

/** O clique nestes é deles, e não de passar a página. */
const CONTROLS = "a[href], button, input, select, textarea, [role=button]";

/**
 * Se a tecla é de quem está com o foco, e não da apresentação. Na página, só o Enter, que segue o
 * link, e o que se digita num campo; num aviso ou na gaveta, também o espaço e as setas.
 */
function ownsKey(target: Element, combo: string): boolean {
  if (combo === "enter" && target.closest(CONTROLS)) return true;
  if (target.closest(".viewer-container")) return isTypingTarget(target);
  return focusOwnsKey(target, combo);
}

/** A página e, fora da apresentação, o zoom, em poucas palavras. */
export function glanceText(
  { page, pageLabel, pages, scale }: Pick<ViewState, "page" | "pageLabel" | "pages" | "scale">,
  presenting: boolean,
): string {
  const place = pageLabel === null ? `${page} de ${pages}` : `${pageLabel} (${page} de ${pages})`;
  return presenting ? place : `Página ${place} · ${formatZoom(scale)}`;
}

export class FullScreen {
  /** O botão que liga e desliga a tela cheia. */
  readonly button = button({
    icon: "maximize",
    command: "fullscreen",
    attrs: { "aria-pressed": "false" },
    onClick: () => this.toggle(),
  });
  /** O que flutua sobre a página, e o que o leitor de tela diz. */
  readonly nodes: readonly HTMLElement[];
  private readonly glance = el("div", { class: "glance", attrs: { "aria-hidden": "true" } });
  private readonly spoken = el("div", { class: "visually-hidden", attrs: { role: "status" } });
  private mode: Mode = "window";
  private presented: DocumentView | null = null;
  /** A apresentação começou com a tela já cheia, e volta a ela. */
  private wasFull = false;
  /** Há um pedido à janela a caminho. */
  private changing = 0;
  private glanced = "";
  private glanceTimer = 0;
  /** A frase de como sair está à vista, e espera o tempo dela. */
  private hinting = false;
  private idleTimer = 0;
  private followTimer = 0;
  /** O botão do mouse desceu com um menu aberto: o clique só o fecha. */
  private closesMenu = false;

  constructor(
    private readonly shell: HTMLElement,
    private readonly host: ScreenHost,
  ) {
    // A faixa que traz a barra de volta: o ponteiro encostado no alto da tela.
    this.nodes = [el("div", { class: "screen-edge" }), this.glance, this.spoken];
    window.addEventListener("resize", () => {
      window.clearTimeout(this.followTimer);
      this.followTimer = window.setTimeout(() => void this.follow(), FOLLOW_MS);
    });
    shell.addEventListener("click", (event) => this.onClick(event));
    shell.addEventListener("pointermove", () => this.wake());
    window.addEventListener("pointerdown", () => (this.closesMenu = hasLayer()), true);
    // Na apresentação a página está sempre inteira na tela.
    shell.addEventListener(
      "wheel",
      (event) => {
        if (!this.presenting || !event.ctrlKey) return;
        event.preventDefault();
        event.stopPropagation();
      },
      { capture: true, passive: false },
    );
    void this.follow();
  }

  /** A janela está em tela cheia, com ou sem apresentação. */
  get active(): boolean {
    return this.mode !== "window";
  }

  get presenting(): boolean {
    return this.mode === "presentation";
  }

  toggle(): void {
    if (this.active) this.leave();
    else void this.enter("full");
  }

  /** Mostra o documento ativo uma página por vez, na tela inteira; de novo, encerra. */
  present(): void {
    if (this.presenting) this.leave();
    else if (this.host.active()?.state.loaded) void this.enter("presentation");
  }

  /** Sai da apresentação ou, fora dela, da tela cheia. */
  leave(): void {
    void this.enter(this.presenting && this.wasFull ? "full" : "window");
  }

  /** Outra aba veio para a frente: a apresentação era da que estava. */
  activated(view: DocumentView | null): void {
    if (this.presenting && view !== this.presented) this.leave();
    this.glanced = "";
    if (this.active && view) this.show(view.info.name, GLANCE_MS);
  }

  /** A aba nova nasce com os painéis como a tela pede. */
  adopt(view: DocumentView): void {
    view.setImmersive(this.active);
  }

  /** Algo mudou na aba ativa: a página ou o zoom novos aparecem por um instante. */
  changed({ state }: DocumentView): void {
    if (!this.active || !state.loaded) return;
    const text = glanceText(state, this.presenting);
    if (text === this.glanced) return;
    this.glanced = text;
    if (!this.hinting) this.show(text, GLANCE_MS);
  }

  /** Durante a apresentação o teclado é dela. Devolve se ela ficou com a tecla. */
  takesKey(event: KeyboardEvent, combo: string): boolean {
    if (!this.presenting || hasLayer()) return false;
    const command = commandOf(combo);
    // Sem as barras, o que há além da página são os avisos.
    if (command === "nextArea" || command === "previousArea") return false;
    // Um link da página abriu a gaveta por cima dela: o Esc a fecha primeiro.
    if (combo === "escape" && this.presented?.state.drawerOpen) {
      event.preventDefault();
      this.presented.setDrawer(false);
      return true;
    }
    // O sinal que se digita, mesmo sendo de um comando da janela, é antes do campo.
    const ofWindow = command !== undefined && !isCommandOf(command, "reading") && combo.length > 1;
    if (!ofWindow && combo !== "escape" && ownsKey(event.target as Element, combo)) return true;
    const action = presentationAction(combo);
    if (action || command || BLOCKED_KEYS.has(combo)) event.preventDefault();
    if (action === "leave") this.leave();
    else if (action) this.turn(action);
    return true;
  }

  /** O menu do botão direito na apresentação; `null` fora dela. */
  entries(): MenuEntry[] | null {
    const view = this.presented;
    if (!this.presenting || !view) return null;
    const { page, pages } = view.state;
    return [
      commandEntry("nextPage", {
        icon: "chevron-right",
        disabled: page >= pages,
        run: () => this.turn("next"),
      }),
      commandEntry("previousPage", {
        icon: "chevron-left",
        disabled: page <= 1,
        run: () => this.turn("previous"),
      }),
      { separator: true },
      { label: "Encerrar apresentação", icon: "x", combo: "escape", run: () => this.leave() },
    ];
  }

  private turn(action: "first" | "last" | "next" | "previous"): void {
    const view = this.presented;
    if (!view) return;
    const { page, pages } = view.state;
    if (action === "first") view.goToPage(1);
    else if (action === "last") view.goToPage(pages);
    else if (action === "previous") view.previousPage();
    else if (page < pages) view.nextPage();
    else this.show("Fim do documento. Esc encerra a apresentação.", GLANCE_MS);
  }

  private onClick(event: MouseEvent): void {
    if (!this.presenting || this.closesMenu || event.button !== 0 || event.defaultPrevented) return;
    const target = event.target as Element;
    if (target.closest(".viewer-container") && !target.closest(CONTROLS)) this.turn("next");
  }

  // ── A janela ──────────────────────────────────────────────────────────────

  private async enter(mode: Mode): Promise<void> {
    const before = this.mode;
    this.wasFull = before === "full" && mode === "presentation";
    this.apply(mode);
    this.changing += 1;
    try {
      await getCurrentWindow().setFullscreen(mode !== "window");
    } catch {
      this.apply(before);
      toast("error", "O Windows não deixou mudar para a tela cheia.");
    } finally {
      this.changing -= 1;
    }
  }

  /**
   * Põe a interface como a janela está. A página recarregada já a encontra em tela cheia, e o
   * sistema pode tirá-la de lá sem passar pelo app.
   */
  private async follow(): Promise<void> {
    if (this.changing > 0) return;
    const full = await getCurrentWindow()
      .isFullscreen()
      .catch(() => this.active);
    if (this.changing === 0 && full !== this.active) this.apply(full ? "full" : "window");
  }

  private apply(mode: Mode): void {
    const before = this.mode;
    if (mode === before) return;
    this.mode = mode;
    const { active, presenting } = this;
    this.shell.classList.toggle("immersive", active);
    this.shell.classList.toggle("presenting", presenting);
    this.button.classList.toggle("active", active);
    this.button.ariaPressed = String(active);
    this.button.replaceChildren(icon(active ? "minimize" : "maximize"));
    this.host.turned();
    for (const view of this.host.views()) view.setImmersive(active);
    if (before === "presentation") this.presented?.setPresenting(false);
    this.presented = presenting ? this.host.active() : null;
    this.presented?.setPresenting(true);
    // Um botão da barra com o foco a manteria à vista.
    this.host.active()?.focus();
    this.wake();
    this.hinting = false;
    this.show("", 0);
    if (mode === "window" || (before === "presentation" && mode === "full")) return;
    this.hint(
      presenting
        ? "Apresentação. Clique ou use as setas para passar a página; Esc encerra."
        : "Tela cheia. A barra volta com o mouse no alto da tela; Esc sai.",
    );
  }

  // ── O que aparece e some ──────────────────────────────────────────────────

  private hint(text: string): void {
    this.hinting = true;
    this.spoken.textContent = text;
    this.show(text, HINT_MS);
  }

  private show(text: string, time: number): void {
    window.clearTimeout(this.glanceTimer);
    if (text === "") {
      this.glance.classList.remove("shown");
      this.spoken.textContent = "";
      return;
    }
    this.glance.textContent = text;
    this.glance.classList.add("shown");
    this.glanceTimer = window.setTimeout(() => {
      this.hinting = false;
      this.glance.classList.remove("shown");
    }, time);
  }

  /** O ponteiro parado sai de cima da página que se apresenta. */
  private wake(): void {
    window.clearTimeout(this.idleTimer);
    this.shell.classList.remove("idle");
    if (!this.presenting) return;
    this.idleTimer = window.setTimeout(() => this.shell.classList.add("idle"), IDLE_MS);
  }
}
