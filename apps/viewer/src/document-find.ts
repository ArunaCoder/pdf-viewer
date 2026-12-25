// A busca de uma aba: o termo digitado, as opções, a contagem e as ocorrências. O pdf.js
// procura; aqui fica o estado que a barra e a lista mostram, e que por isso sobrevive à troca
// de aba.

import { ListingFindController } from "./find-controller";
import type { FindResults } from "./find-results";
import { type EventBus, type PDFFindController, type PDFLinkService, viewerLib } from "./pdfjs";
import type { Term } from "./text-search";

export type FindStatus = "idle" | "found" | "not_found" | "wrapped" | "pending";

export interface FindState {
  /** O texto como foi digitado. */
  query: string;
  status: FindStatus;
  current: number;
  total: number;
  /** Ainda há páginas por procurar, e a contagem pode subir. */
  searching: boolean;
}

export interface FindOptions {
  caseSensitive: boolean;
  matchDiacritics: boolean;
  entireWord: boolean;
  /** Se todas as ocorrências ficam marcadas na página, ou só a atual. */
  highlightAll: boolean;
}

export interface DocumentFindHost {
  /** Chamado a cada mudança do estado. */
  changed(): void;
  /** Uma busca nova achou o primeiro resultado; o documento ainda não rolou até ele. */
  firstMatch(): void;
  /** Mais uma página foi procurada. */
  searched(): void;
  /** Se a aba está à vista. */
  visible(): boolean;
}

interface MatchesCount {
  current: number;
  total: number;
}

const NOTHING = { status: "idle", current: 0, total: 0, searching: false } as const;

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
  readonly state: FindState = { query: "", ...NOTHING };
  readonly options: Readonly<FindOptions> = {
    caseSensitive: false,
    matchDiacritics: false,
    entireWord: false,
    highlightAll: true,
  };
  private readonly finder: ListingFindController;
  /** O termo que o pdf.js está procurando; vazio quando não há busca. */
  private term = "";
  private matched = false;
  /** O resultado chegou com a aba oculta, onde o documento não rola até ele. */
  private unseen = false;

  constructor(
    private readonly eventBus: EventBus,
    linkService: PDFLinkService,
    private readonly host: DocumentFindHost,
  ) {
    this.finder = new ListingFindController({ eventBus, linkService }, () => this.pageSearched());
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

  get controller(): PDFFindController {
    return this.finder;
  }

  /** As ocorrências; até a busca nova chegar à primeira página, ainda são as da anterior. */
  get results(): FindResults {
    return this.finder.results;
  }

  /** A posição da ocorrência em destaque na lista; -1 se não há uma. */
  get current(): number {
    return this.term === "" ? -1 : this.finder.current;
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
    if (!repeat) {
      this.finder.listen();
      Object.assign(this.state, { current: 0, total: 0, searching: true });
    }
    this.dispatch(repeat ? "again" : "", previous);
  }

  /** Procura `term`, com as exigências dele, e vai à primeira ocorrência do documento. */
  runFromStart({ query, options }: Term): void {
    Object.assign(this.options, options);
    this.finder.fromStart = true;
    this.run(query, { again: false, previous: false });
  }

  /** Vai à ocorrência na posição `index` da lista. */
  goTo(index: number): void {
    const occurrence = this.results.at(index);
    if (this.term !== "" && occurrence && this.finder.aimAt(occurrence)) this.dispatch("again");
  }

  /** Muda uma opção, e refaz a busca com ela. */
  setOption(name: keyof FindOptions, value: boolean): void {
    Object.assign(this.options, { [name]: value });
    if (this.term === "") this.host.changed();
    // O que muda é só o que está marcado na página: as ocorrências são as mesmas.
    else if (name === "highlightAll") this.dispatch("highlightallchange");
    else this.run(this.state.query, { again: false, previous: false });
  }

  /** A aba voltou à frente: o resultado que ninguém viu é procurado de novo, e aparece. */
  resume(): void {
    if (!this.unseen) return;
    this.unseen = false;
    this.run(this.state.query, { again: false, previous: false });
  }

  clear(): void {
    this.term = "";
    this.finder.forget();
    Object.assign(this.state, { query: "", ...NOTHING });
    this.eventBus.dispatch("findbarclose", { source: this });
    this.host.changed();
  }

  private dispatch(type: "" | "again" | "highlightallchange", findPrevious = false): void {
    this.eventBus.dispatch("find", {
      source: this,
      type,
      query: this.term,
      ...this.options,
      findPrevious,
    });
  }

  private pageSearched(): void {
    this.state.searching = !this.results.done;
    if (!this.state.searching) this.host.changed();
    this.host.searched();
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
