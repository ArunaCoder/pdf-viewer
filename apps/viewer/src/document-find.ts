// A busca de uma aba: o termo digitado, as opções e a contagem. O pdf.js procura; aqui fica o
// estado que a barra mostra, e que por isso sobrevive à troca de aba.

import { type EventBus, type PDFFindController, type PDFLinkService, viewerLib } from "./pdfjs";

export type FindStatus = "idle" | "found" | "not_found" | "wrapped" | "pending";

export interface FindState {
  /** O texto como foi digitado. */
  query: string;
  status: FindStatus;
  current: number;
  total: number;
}

export interface FindOptions {
  caseSensitive: boolean;
  entireWord: boolean;
}

interface MatchesCount {
  current: number;
  total: number;
}

const FIND_STATUS: Record<number, FindStatus> = {
  [viewerLib.FindState.FOUND]: "found",
  [viewerLib.FindState.NOT_FOUND]: "not_found",
  [viewerLib.FindState.WRAPPED]: "wrapped",
  [viewerLib.FindState.PENDING]: "pending",
};

function isFound(status: FindStatus): boolean {
  return status === "found" || status === "wrapped";
}

export class DocumentFind {
  readonly controller: PDFFindController;
  readonly state: FindState = { query: "", status: "idle", current: 0, total: 0 };
  readonly options: FindOptions = { caseSensitive: false, entireWord: false };
  /** O termo que o pdf.js está procurando; vazio quando não há busca. */
  private term = "";
  private matched = false;
  /** O resultado chegou com a aba oculta, onde o documento não rola até ele. */
  private unseen = false;

  /**
   * `changed` a cada mudança do estado; `firstMatch` quando uma busca nova acha o primeiro
   * resultado, antes de o documento rolar até ele; `visible` diz se a aba está à vista.
   */
  constructor(
    private readonly eventBus: EventBus,
    linkService: PDFLinkService,
    private readonly host: { changed(): void; firstMatch(): void; visible(): boolean },
  ) {
    this.controller = new viewerLib.PDFFindController({
      eventBus,
      linkService,
      updateMatchesCountOnProgress: true,
    });
    eventBus.on("updatefindmatchescount", ({ matchesCount }: { matchesCount: MatchesCount }) => {
      // Até o termo novo achar algo, a contagem que chega ainda é a do anterior.
      if (this.state.status !== "pending") this.update({}, matchesCount);
    });
    eventBus.on(
      "updatefindcontrolstate",
      ({ state, matchesCount }: { state: number; matchesCount: MatchesCount }) => {
        const status = FIND_STATUS[state] ?? "idle";
        this.unseen = this.term !== "" && isFound(status) && !this.host.visible();
        this.update({ status }, status === "pending" ? {} : matchesCount);
      },
    );
  }

  /** Procura `query`; com `again`, vai ao resultado seguinte do mesmo termo. */
  run(query: string, { again, previous }: { again: boolean; previous: boolean }): void {
    const term = query.trim();
    if (term === "") {
      this.clear();
      this.state.query = query;
      return;
    }
    const repeat = again && term === this.term;
    if (this.term === "") this.matched = false;
    this.term = term;
    this.state.query = query;
    if (!repeat) Object.assign(this.state, { current: 0, total: 0 });
    this.eventBus.dispatch("find", {
      source: this,
      type: repeat ? "again" : "",
      query: term,
      caseSensitive: this.options.caseSensitive,
      entireWord: this.options.entireWord,
      highlightAll: true,
      findPrevious: previous,
      matchDiacritics: false,
    });
  }

  /** A aba voltou à frente: o resultado que ninguém viu é procurado de novo, e aparece. */
  resume(): void {
    if (!this.unseen) return;
    this.unseen = false;
    this.run(this.state.query, { again: false, previous: false });
  }

  clear(): void {
    this.term = "";
    Object.assign(this.state, { query: "", status: "idle", current: 0, total: 0 });
    this.eventBus.dispatch("findbarclose", { source: this });
    this.host.changed();
  }

  /**
   * O pdf.js segue contando, e responde ao fim da busca, depois de ela já ter sido limpa: sem
   * termo, o que ele diz não é de busca nenhuma.
   */
  private update(status: Partial<FindState>, count: Partial<MatchesCount>): void {
    if (this.term === "") return;
    Object.assign(this.state, status, count);
    if (!this.matched && !this.unseen && isFound(this.state.status)) {
      this.matched = true;
      this.host.firstMatch();
    }
    this.host.changed();
  }
}
