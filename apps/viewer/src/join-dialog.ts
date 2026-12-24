// O diálogo de juntar PDFs: a lista dos arquivos, na ordem em que entram no novo.
//
// Cada arquivo é lido ao entrar na lista, um de cada vez, para dizer antes quantas páginas
// tem, se pede senha e o que o autor não permite. Os bytes não ficam: são lidos de novo na
// hora de juntar.

import {
  currentPiece,
  factsOf,
  joinPieces,
  type OpenPdf,
  type Piece,
  passwordProblem,
  readFacts,
  wasEdited,
} from "./assembly";
import { assembleAndSave, ExplainedFailure, notesBox } from "./assembly-dialog";
import {
  type JoinState,
  joinNotes,
  joinRefusal,
  joinSummary,
  MAX_JOIN_BYTES,
  type PdfFacts,
  readyFacts,
} from "./assembly-notes";
import { askPassword } from "./dialogs";
import { el } from "./dom";
import { countLabel, formatBytes } from "./format";
import { type IconName, icon } from "./icons";
import {
  type ChosenFile,
  chosenFileBytes,
  IpcFailure,
  type PageOrigin,
  pickFilesToJoin,
  toFailure,
} from "./ipc";
import { enableDrag, move } from "./list-order";
import { button, type Modal, modal } from "./ui";

/** De onde vem um item da lista: a aba aberta ou um arquivo escolhido. */
interface Source {
  name: string;
  size: number;
  origin: PageOrigin;
  /** O que só vale para esta origem, para a linha do item. */
  note: string | null;
  piece: (password: string | null) => Promise<Piece>;
  facts: (password: string | null, signal: AbortSignal) => Promise<PdfFacts>;
}

function openSource(open: OpenPdf): Source {
  return {
    name: open.info.name,
    size: open.info.size ?? 0,
    origin: { kind: "document", id: open.info.id },
    note: wasEdited(open) ? "com o que você preencheu" : null,
    piece: () => currentPiece(open),
    facts: () => factsOf(open.pdf),
  };
}

function fileSource({ id, name, size }: ChosenFile): Source {
  const piece = async (password: string | null): Promise<Piece> => ({
    bytes: new Uint8Array(await chosenFileBytes(id)),
    password,
  });
  return {
    name,
    size,
    origin: { kind: "file", id },
    note: null,
    piece,
    facts: async (password, signal) => readFacts(await piece(password), signal),
  };
}

interface Item {
  source: Source;
  password: string | null;
  state: JoinState;
  /** Avisa que ele saiu da lista. */
  removed: AbortController;
  row: Row;
}

/** Abre o diálogo com o documento da aba à frente, se houver, já na lista. */
export function showJoin(open: OpenPdf | null): void {
  const dialog = new JoinDialog();
  if (open) dialog.insert(openSource(open));
}

const NOTES_ID = "join-notes";

class JoinDialog {
  private readonly dialog: Modal;
  private items: Item[] = [];
  /** A leitura em curso; a do arquivo seguinte espera por ela. */
  private reading: Promise<void> = Promise.resolve();
  private readonly leaving = new AbortController();

  private readonly list = el("ol", {
    class: "join-list",
    attrs: { "aria-label": "Arquivos, na ordem do novo" },
  });
  private readonly empty = el("p", {
    class: "join-empty",
    text: "Adicione os PDFs que vão formar o arquivo novo.",
  });
  private readonly add = button({
    label: "Adicionar PDFs…",
    icon: "plus",
    variant: "soft",
    onClick: () => this.pick(),
  });
  /** Diz ao leitor de tela o que mudou na lista. */
  private readonly news = el("p", { class: "visually-hidden", attrs: { role: "status" } });
  private readonly problem = el("p", { class: "field-error", attrs: { role: "alert" } });
  private readonly summary = el("p", { class: "form-summary", attrs: { role: "status" } });
  private readonly notes = notesBox(NOTES_ID);
  private readonly submit = button({
    label: "Juntar…",
    icon: "merge",
    variant: "primary",
    attrs: { "aria-describedby": NOTES_ID },
    onClick: () => void this.join(),
  });

  constructor() {
    this.dialog = modal({
      title: "Juntar PDFs",
      subtitle: "Um arquivo novo com as páginas de todos; os originais não mudam",
      icon: "merge",
      size: "md",
      // A lista montada se perderia num clique fora.
      dismissible: false,
    });
    void this.dialog.closed.then(() => this.leaving.abort());
    this.dialog.body.append(
      el("div", { class: "form" }, [
        this.empty,
        this.list,
        el("div", {}, [this.add]),
        this.news,
        this.problem,
        this.summary,
        this.notes.root,
      ]),
    );
    this.dialog.footer.append(
      button({ label: "Cancelar", onClick: this.dialog.close }),
      this.submit,
    );
    enableDrag(this.list, {
      grip: ".join-grip",
      scroller: this.dialog.body,
      moved: (from, to) => this.reorder(from, to),
      done: (from, to) => {
        // A linha que mudou de lugar levou o foco com ela, e o perdeu.
        this.items[to]?.row.root.focus({ preventScroll: true });
        if (from !== to) this.announcePosition(to);
      },
    });
    this.render();
    this.add.focus();
  }

  // ── A lista ───────────────────────────────────────────────────────────────

  insert(source: Source): void {
    const item: Item = {
      source,
      password: null,
      state: { kind: "reading" },
      removed: new AbortController(),
      row: buildRow(source.name, {
        unlock: () => void this.unlock(item),
        up: () => this.step(item, -1),
        down: () => this.step(item, 1),
        remove: () => this.remove(item),
      }),
    };
    this.items.push(item);
    this.list.append(item.row.root);
    this.render();
    this.read(item);
  }

  private async pick(): Promise<void> {
    this.problem.textContent = "";
    let files: ChosenFile[];
    try {
      files = await pickFilesToJoin();
    } catch (error) {
      this.problem.textContent = toFailure(error).message;
      return;
    }
    if (this.leaving.signal.aborted || files.length === 0) return;
    for (const file of files) this.insert(fileSource(file));
    this.news.textContent = `${countLabel(files.length, "arquivo adicionado", "arquivos adicionados")}.`;
  }

  /** Põe `item` na fila de leitura: um de cada vez, para não ter todos na memória. */
  private read(item: Item): void {
    const signal = AbortSignal.any([this.leaving.signal, item.removed.signal]);
    this.reading = this.reading.then(async () => {
      if (signal.aborted) return;
      const state = await stateOf(item, signal);
      if (signal.aborted) return;
      item.state = state;
      this.render();
    });
  }

  private async unlock(item: Item): Promise<void> {
    const wasWrong = item.state.kind === "locked" && item.state.wasWrong;
    const { name } = item.source;
    const password = await askPassword(name, wasWrong, this.leaving.signal, "Cancelar");
    if (password === null) return;
    item.password = password;
    item.state = { kind: "reading" };
    this.render();
    // O botão da senha saiu da tela com o foco nele.
    item.row.root.focus();
    this.read(item);
  }

  private remove(item: Item): void {
    const index = this.items.indexOf(item);
    item.removed.abort();
    item.row.root.remove();
    this.items.splice(index, 1);
    this.news.textContent = `${item.source.name} saiu da lista.`;
    this.render();
    const next = this.items[Math.min(index, this.items.length - 1)];
    (next?.row.remove ?? this.add).focus();
  }

  private step(item: Item, by: -1 | 1): void {
    const { up, down } = item.row;
    const [pressed, other] = by < 0 ? [up, down] : [down, up];
    const from = this.items.indexOf(item);
    this.reorder(from, from + by);
    this.announcePosition(from + by);
    // Mudar de lugar tirou o foco do botão; na ponta da lista, o que ainda serve é o outro.
    (pressed.disabled ? other : pressed).focus();
  }

  private reorder(from: number, to: number): void {
    this.items = move(this.items, from, to);
    const row = this.items[to]?.row.root;
    if (row) this.list.insertBefore(row, this.items[to + 1]?.row.root ?? null);
    row?.scrollIntoView({ block: "nearest" });
    this.render();
  }

  private announcePosition(index: number): void {
    const item = this.items[index];
    if (item) this.news.textContent = `${item.source.name}: ${index + 1}º de ${this.items.length}.`;
  }

  private render(): void {
    const { items } = this;
    this.empty.hidden = items.length > 0;
    this.list.hidden = items.length === 0;
    for (const [index, item] of items.entries()) {
      renderDetail(item);
      item.row.up.disabled = index === 0;
      item.row.down.disabled = index === items.length - 1;
    }
    const { text, isReady } = joinSummary(
      items.map(({ source, state }) => ({ size: source.size, state })),
    );
    // Reescrito igual, o leitor de tela o leria de novo.
    if (this.summary.textContent !== text) this.summary.textContent = text;
    this.submit.disabled = !isReady;
    this.notes.show(joinNotes(readyFacts(items)));
  }

  // ── O arquivo novo ────────────────────────────────────────────────────────

  private async join(): Promise<void> {
    const items = [...this.items];
    await assembleAndSave(this.dialog, {
      problem: this.problem,
      build: async (signal) => joinPieces(await piecesOf(items, signal), signal),
      origins: items.map(({ source }) => source.origin),
      done: (path) => `${items.length} PDFs reunidos em ${path}`,
    });
  }
}

/** O que a leitura de `item` diz dele. */
async function stateOf({ source, password }: Item, signal: AbortSignal): Promise<JoinState> {
  if (source.size > MAX_JOIN_BYTES) {
    const limit = formatBytes(MAX_JOIN_BYTES);
    return { kind: "refused", reason: `Passa sozinho dos ${limit} que se podem juntar.` };
  }
  try {
    const facts = await source.facts(password, signal);
    const reason = joinRefusal(facts);
    return reason === null ? { kind: "ready", facts } : { kind: "refused", reason };
  } catch (error) {
    const problem = passwordProblem(error);
    if (problem !== null) return { kind: "locked", wasWrong: problem === "wrong" };
    const reason =
      error instanceof IpcFailure
        ? error.message
        : "O arquivo está danificado ou não é um PDF válido.";
    return { kind: "refused", reason };
  }
}

/** Os PDFs inteiros, na ordem da lista. A falha de um diz de qual é. */
async function piecesOf(items: readonly Item[], signal: AbortSignal): Promise<Piece[]> {
  const pieces: Piece[] = [];
  for (const { source, password } of items) {
    signal.throwIfAborted();
    try {
      pieces.push(await source.piece(password));
    } catch (error) {
      if (!(error instanceof IpcFailure)) throw error;
      throw new ExplainedFailure(`${source.name}: ${error.message}`, error);
    }
  }
  return pieces;
}

// ── A linha ─────────────────────────────────────────────────────────────────

interface Row {
  root: HTMLLIElement;
  detail: HTMLElement;
  unlock: HTMLButtonElement;
  up: HTMLButtonElement;
  down: HTMLButtonElement;
  remove: HTMLButtonElement;
}

type RowActions = Record<"unlock" | "up" | "down" | "remove", () => void>;

function buildRow(name: string, actions: RowActions): Row {
  const control = (title: string, image: IconName, onClick: () => void): HTMLButtonElement =>
    button({ icon: image, title, size: "sm", onClick });
  const detail = el("p", { class: "join-detail" });
  const unlock = button({
    label: "Digitar senha",
    size: "sm",
    variant: "soft",
    attrs: { "aria-label": `Digitar a senha de ${name}` },
    onClick: actions.unlock,
  });
  const up = control(`Mover ${name} para cima`, "chevron-up", actions.up);
  const down = control(`Mover ${name} para baixo`, "chevron-down", actions.down);
  const remove = control(`Tirar ${name} da lista`, "x", actions.remove);
  const root = el("li", { class: "join-row", attrs: { tabindex: "-1" } }, [
    el("span", { class: "join-grip", title: "Arraste para mudar a ordem" }, [icon("grip", 16)]),
    el("div", { class: "join-text" }, [
      el("span", { class: "join-name", text: name, title: name }),
      detail,
    ]),
    unlock,
    el("div", { class: "join-controls" }, [up, down, remove]),
  ]);
  return { root, detail, unlock, up, down, remove };
}

function renderDetail({ source, state, row }: Item): void {
  row.unlock.hidden = state.kind !== "locked";
  row.root.classList.toggle("refused", state.kind === "refused");
  const text = detailText(source, state);
  if (row.detail.textContent === text) return;
  const spinner = state.kind === "reading" ? el("span", { class: "spinner" }) : null;
  row.detail.replaceChildren(...(spinner ? [spinner] : []), text);
}

function detailText({ size, note }: Source, state: JoinState): string {
  switch (state.kind) {
    case "reading":
      return "Lendo…";
    case "locked":
      return state.wasWrong ? "Senha incorreta" : "Protegido por senha";
    case "refused":
      return state.reason;
    default: {
      const pages = countLabel(state.facts.pages, "página", "páginas");
      return [pages, formatBytes(size), note].filter((part) => part !== null).join(" · ");
    }
  }
}
