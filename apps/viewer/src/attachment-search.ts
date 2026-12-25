// A busca no conteúdo dos anexos: lê um por vez, procura nele e diz o que achou ou, com o
// motivo, que não o buscou. Digitar outra coisa abandona a anterior.

import { error as logError } from "@tauri-apps/plugin-log";
import { AttachmentReader, canRetry } from "./attachment-reader";
import { createBreather } from "./breather";
import { type Excerpt, excerpt } from "./find-results";
import type { Attachment } from "./ipc";
import { type Gap, type Reading, type Refusal, Refused } from "./searchable-text";
import { searchPages, type Term } from "./text-search";

/** Quanto uma busca inteira pode levar antes de parar e perguntar se continua. */
const TOTAL_MS = 600_000;

/** O que a busca diz de um anexo. */
export type Outcome =
  | { kind: "waiting" }
  | { kind: "refused"; reason: Refusal }
  | {
      kind: "searched";
      total: number;
      /** A primeira ocorrência; a página só existe em PDF. */
      first: { page: number | null; excerpt: Excerpt } | null;
      gaps: readonly Gap[];
    };

const WAITING: Outcome = { kind: "waiting" };

export class AttachmentSearch {
  /** Pelo id do anexo; vazio quando não há busca. */
  readonly outcomes = new Map<number, Outcome>();
  /** O que se procura; `null` quando não há busca. */
  term: Term | null = null;
  /** O nome do anexo que está sendo lido. */
  reading: string | null = null;
  private readonly reader: AttachmentReader;
  private attachments: readonly Attachment[] = [];
  private run: AbortController | null = null;

  /** `changed` a cada anexo que termina, e quando a busca começa ou para. */
  constructor(
    documentId: number,
    private readonly changed: () => void,
  ) {
    this.reader = new AttachmentReader(documentId);
  }

  get running(): boolean {
    return this.run !== null;
  }

  /** Procura `term` em `attachments`, no lugar da busca que houver. */
  start(attachments: readonly Attachment[], term: Term): void {
    this.run?.abort();
    this.term = term;
    this.attachments = attachments;
    this.outcomes.clear();
    for (const { id } of attachments) this.outcomes.set(id, WAITING);
    void this.work(attachments, term);
  }

  /** Para onde está, e o que falta fica por buscar. */
  stop(): void {
    if (!this.running) return;
    this.halt();
    for (const [id, { kind }] of this.outcomes) {
      if (kind === "waiting") this.outcomes.set(id, { kind: "refused", reason: "stopped" });
    }
    this.changed();
  }

  /** Quantos ficaram pelo caminho e podem ser buscados agora. */
  get resumable(): number {
    return this.running ? 0 : this.attachments.filter(({ id }) => this.isResumable(id)).length;
  }

  /** Busca nos que ficaram pelo caminho; o que já se achou continua. */
  resume(): void {
    const { term } = this;
    if (term === null || this.running) return;
    const left = this.attachments.filter(({ id }) => this.isResumable(id));
    for (const { id } of left) this.outcomes.set(id, WAITING);
    this.reader.retry();
    void this.work(left, term);
  }

  /** Esquece a busca; o texto já lido fica para a próxima. */
  clear(): void {
    this.halt();
    this.term = null;
    this.attachments = [];
    this.outcomes.clear();
  }

  /** O texto em que a ocorrência foi achada, para mostrá-la no lugar. */
  read(attachment: Attachment): Promise<Reading> {
    return this.reader.read(attachment);
  }

  private halt(): void {
    this.run?.abort();
    this.run = null;
    this.reader.cancel();
  }

  private isResumable(id: number): boolean {
    const outcome = this.outcomes.get(id);
    if (outcome?.kind === "refused") return canRetry(outcome.reason);
    return outcome?.kind === "searched" && canRetry({ pages: [], paged: true, gaps: outcome.gaps });
  }

  private async work(attachments: readonly Attachment[], term: Term): Promise<void> {
    const run = new AbortController();
    this.run = run;
    this.reader.startSearch();
    this.changed();
    let late = false;
    const timer = window.setTimeout(() => {
      late = true;
      this.reader.expire();
    }, TOTAL_MS);
    // A leitura em curso passa para a busca seguinte, e o prazo dela não é o desta.
    run.signal.addEventListener("abort", () => window.clearTimeout(timer));
    for (const attachment of this.reader.soonestFirst(attachments)) {
      this.reading = this.reader.has(attachment.id) ? null : attachment.name;
      const outcome: Outcome =
        late && this.reading !== null
          ? { kind: "refused", reason: "time" }
          : await this.searchIn(attachment, term, run.signal);
      if (run.signal.aborted) return;
      this.outcomes.set(attachment.id, outcome);
      this.changed();
    }
    window.clearTimeout(timer);
    this.run = null;
    this.reading = null;
    this.reader.rest();
    this.changed();
  }

  private async searchIn(
    attachment: Attachment,
    term: Term,
    signal: AbortSignal,
  ): Promise<Outcome> {
    try {
      const { pages, paged, gaps } = await this.reader.read(attachment);
      let total = 0;
      let first: Extract<Outcome, { kind: "searched" }>["first"] = null;
      await searchPages(pages, term, { signal, breathe: createBreather() }, (page, matches) => {
        total += matches.length;
        const [match] = matches;
        if (match && !first) {
          first = { page: paged ? page + 1 : null, excerpt: excerpt(pages[page] ?? "", match) };
        }
      });
      return { kind: "searched", total, first, gaps };
    } catch (error) {
      if (error instanceof Refused) return { kind: "refused", reason: error.reason };
      // Só o nome do erro: a mensagem poderia citar o conteúdo do anexo.
      const name = error instanceof Error ? error.name : typeof error;
      if (!signal.aborted) void logError(`could not search an attachment: ${name}`);
      return { kind: "refused", reason: "failed" };
    }
  }
}
