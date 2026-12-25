// A tela inicial e os recentes: a lista na tela, o menu com um documento aberto, e o que se faz
// com cada um.

import { shortcutText } from "./commands";
import { distinctNames } from "./document-names";
import { clear, el } from "./dom";
import { confirmForgetting } from "./forgetting";
import { type IconName, icon } from "./icons";
import {
  clearRecent,
  type DocumentInfo,
  openRecent,
  type RecentEntry,
  recentDocuments,
  removeRecent,
  toFailure,
} from "./ipc";
import { focusRecent, fullPath, recentSection } from "./recents";
import { settings } from "./settings";
import { button, commandEntry, type MenuEntry, showMenu, toast } from "./ui";

/** O que a tela inicial pede à casca. */
export interface HomeHost {
  /** Escolher um arquivo. */
  pick(): void;
  /** Juntar arquivos num só. */
  joinFiles(): void;
  /** Mostrar o documento que acabou de abrir. */
  show(info: DocumentInfo): void;
  /** Reabrir a última aba fechada. */
  reopenTab(): void;
  /** O histórico foi apagado. */
  erased(): void;
  /** Até o Rust saber de todas as abas que já fecharam: só então elas são recentes. */
  settled(): Promise<unknown>;
}

/** O que o app faz, dito a quem ainda não abriu nada nele. */
const FEATURES: ReadonlyArray<readonly [IconName, string]> = [
  ["paperclip", "Anexos embutidos"],
  ["search", "Busca no texto"],
  ["layers", "Miniaturas e sumário"],
  ["lock", "PDFs protegidos"],
];

export class Home {
  /** Recebe o foco para as setas chegarem à lista, e rola quando ela não cabe. */
  readonly root = el("div", { class: "welcome", attrs: { tabindex: "-1" } });
  /** Tira da tela o aviso de que um recente não abriu. */
  private dismissFailure: (() => void) | null = null;
  /** Conta as consultas: a resposta que demorou não desfaz a de depois dela. */
  private asked = 0;

  constructor(private readonly host: HomeHost) {
    this.root.addEventListener("keydown", (event) => {
      if (event.target === this.root && event.key === "ArrowDown") {
        event.preventDefault();
        focusRecent(this.root, 0);
      }
    });
  }

  get shown(): boolean {
    return !this.root.hidden;
  }

  /** Mostra a tela, com os recentes de agora, ou a esconde. */
  async setShown(shown: boolean): Promise<void> {
    this.root.hidden = !shown;
    if (shown) await this.refresh();
  }

  focus(): void {
    this.root.focus({ preventScroll: true });
  }

  async refresh(): Promise<void> {
    if (!this.shown) return;
    this.asked += 1;
    const { asked } = this;
    const recent = await this.list();
    if (asked !== this.asked) return;
    const row = document.activeElement?.closest<HTMLElement>(".recent-row")?.dataset.recent;
    this.render(recent);
    if (document.activeElement !== document.body) return;
    // O teclado estava num item, que a tela refez, ou em lugar nenhum.
    const position = recent.findIndex(({ id }) => String(id) === row);
    if (position < 0) this.focus();
    else focusRecent(this.root, position);
  }

  /** Os recentes que ainda não têm aba. */
  private async list(): Promise<RecentEntry[]> {
    await this.host.settled();
    try {
      return await recentDocuments();
    } catch (error) {
      toast("error", toFailure(error).message);
      return [];
    }
  }

  /** O menu dos recentes, que é como se chega a eles com um documento aberto. */
  async showMenu(anchor: HTMLElement): Promise<void> {
    const recent = await this.list();
    const names = distinctNames(recent);
    const none = settings().privacy.rememberDocuments
      ? "Nenhum outro documento recente"
      : "Os recentes estão desligados";
    const entries: MenuEntry[] =
      recent.length === 0
        ? [{ label: none, disabled: true, run: () => undefined }]
        : recent.map((entry, index) => ({
            label: names[index] ?? entry.name,
            title: fullPath(entry),
            run: () => void this.open(entry),
          }));
    showMenu(anchor, [
      { heading: "Recentes" },
      ...entries,
      { separator: true },
      commandEntry("reopenTab", { icon: "rotate-ccw", run: () => this.host.reopenTab() }),
    ]);
  }

  // ── Os recentes ───────────────────────────────────────────────────────────

  private async open(entry: RecentEntry): Promise<void> {
    try {
      this.host.show(await openRecent(entry.id));
    } catch (error) {
      const failure = toFailure(error);
      const gone = failure.code === "file_not_found" || failure.code === "location_unavailable";
      this.dismissFailure = toast(
        "error",
        `${entry.name}: ${failure.message}`,
        gone ? { label: "Tirar da lista", run: () => void this.remove(entry) } : undefined,
      );
      await this.refresh();
    }
  }

  private async remove(entry: RecentEntry): Promise<void> {
    const focused = document.activeElement;
    const byItem = focused instanceof HTMLElement && focused.classList.contains("recent-item");
    this.dismissFailure?.();
    const rows = [...this.root.querySelectorAll<HTMLElement>(".recent-row")];
    const position = rows.findIndex((row) => row.dataset.recent === String(entry.id));
    try {
      const accepted = await confirmForgetting({
        recentId: entry.id,
        title: "Tirar da lista?",
        action: "Tirar da lista",
        subtitle: entry.name,
      });
      if (!accepted) return;
      await removeRecent(entry.id);
    } catch (error) {
      toast("error", toFailure(error).message);
    }
    if (!this.shown) return;
    await this.refresh();
    // O botão acionado saiu com o item: o foco passa para o vizinho, e não para o nada.
    const found = focusRecent(this.root, position, byItem ? ".recent-item" : ".recent-remove");
    if (!found) this.root.querySelector<HTMLElement>(".btn-primary")?.focus();
  }

  private async clear(): Promise<void> {
    try {
      if (!(await confirmForgetting({ title: "Limpar os recentes?", action: "Limpar" }))) return;
      await clearRecent();
    } catch (error) {
      toast("error", toFailure(error).message);
    }
    this.erased();
  }

  /** O que o Rust lembrava se foi, e com ele o que a tela ainda oferecia. */
  erased(): void {
    this.host.erased();
    void this.refresh();
  }

  // ── A tela ────────────────────────────────────────────────────────────────

  private render(recent: readonly RecentEntry[]): void {
    clear(this.root);
    this.root.classList.toggle("first-use", recent.length === 0);
    this.root.append(this.hero(recent.length === 0));
    if (recent.length === 0) return;
    this.root.append(
      recentSection(recent, {
        open: (entry) => void this.open(entry),
        remove: (entry) => void this.remove(entry),
        clear: () => void this.clear(),
      }),
    );
  }

  /** O começo da tela. Sem recentes, ela apresenta o app; com eles, dá lugar à lista. */
  private hero(first: boolean): HTMLElement {
    const forgetful = first && !settings().privacy.rememberDocuments;
    return el("div", { class: "welcome-hero" }, [
      el("div", { class: "hero-mark" }, [icon("file-pdf", first ? 44 : 26)]),
      el("div", { class: "hero-text" }, [
        el("h1", { class: "hero-title" }, [el("span", { text: "Violeta" })]),
        el("p", { class: "hero-tagline", text: "Leia o PDF — e tudo o que vem dentro dele." }),
      ]),
      el("div", { class: "hero-actions" }, [
        el("div", { class: "hero-buttons" }, [
          button({
            label: "Abrir PDF…",
            icon: "folder-open",
            variant: "primary",
            command: "open",
            onClick: () => this.host.pick(),
          }),
          button({
            label: "Juntar PDFs…",
            icon: "merge",
            command: "joinFiles",
            onClick: () => this.host.joinFiles(),
          }),
        ]),
        el("span", { class: "hero-hint" }, [
          "ou arraste arquivos para a janela · ",
          el("kbd", { text: shortcutText("open") }),
        ]),
      ]),
      first
        ? el(
            "ul",
            { class: "feature-chips" },
            FEATURES.map(([name, label]) =>
              el("li", {}, [icon(name, 15), el("span", { text: label })]),
            ),
          )
        : null,
      forgetful
        ? el("p", {
            class: "hero-hint",
            text: "Os documentos abertos não ficam nesta tela: a lista está desligada nas Configurações.",
          })
        : null,
    ]);
  }
}
