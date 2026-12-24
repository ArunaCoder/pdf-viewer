// O buscador do pdf.js, com o que falta nele para uma lista de resultados: contar o que achou em
// cada página e ir a uma ocorrência qualquer. O que se usa dele aqui está nos tipos do pacote,
// marcado como interno; os testes da busca acusam a versão que o mudar.

import { FindResults, type Occurrence } from "./find-results";
import { type EventBus, type PDFLinkService, viewerLib } from "./pdfjs";

const NOWHERE = { pageIdx: -1, matchIdx: -1 };

export class ListingFindController extends viewerLib.PDFFindController {
  readonly results = new FindResults();
  /** Se há uma busca em curso ou terminada: a que foi limpa ainda corre até o fim. */
  private listing = false;
  /** A próxima busca para na primeira ocorrência do documento, e não na página que se lê. */
  fromStart = false;

  /** `searched` depois de cada página procurada. */
  constructor(
    options: { eventBus: EventBus; linkService: PDFLinkService },
    private readonly searched: () => void,
  ) {
    super({ ...options, updateMatchesCountOnProgress: true });
  }

  /** Vem uma busca nova, e o que ela achar entra na lista. */
  listen(): void {
    this.listing = true;
    this.results.expire();
  }

  /** Esquece o que ela achou. */
  forget(): void {
    this.listing = false;
    this.results.restart(0);
  }

  override match(query: string | string[], text: string, page: number) {
    const matches = super.match(query, text, page);
    // Com uma busca nova à espera, esta ainda é da anterior, e o pdf.js também a descarta.
    if (!this.listing || this._dirtyMatch) return matches;
    if (this._pageMatches?.length === 0) this.results.restart(this._linkService.pagesCount);
    this.results.add(page, text, matches ?? []);
    this.searched();
    if (this.fromStart && page === 0) this.resumeAtStart();
    return matches;
  }

  /** O pdf.js espera a página que se lê para escolher a ocorrência; passa a esperar a primeira. */
  private resumeAtStart(): void {
    this.fromStart = false;
    if (this._resumePageIdx === null) return;
    this._resumePageIdx = 0;
    Object.assign(this._offset ?? {}, { pageIdx: 0 });
  }

  /** A posição, na lista, da ocorrência em destaque; -1 se não há uma. */
  get current(): number {
    const { pageIdx, matchIdx } = this.selected ?? NOWHERE;
    return this.results.positionOf({ page: pageIdx, match: matchIdx });
  }

  /** Prepara o próximo "de novo" para parar em `occurrence`; `false` se ela já não existe. */
  aimAt({ page, match }: Occurrence): boolean {
    if (this._dirtyMatch || match >= (this._pageMatches?.[page]?.length ?? 0)) return false;
    const before = this.selected ?? NOWHERE;
    // Com a ocorrência em destaque fora da tela, o pdf.js procuraria tudo outra vez e pararia
    // na página que se lê; sem nenhuma em destaque, ele segue de onde se disser.
    this._selected = { ...NOWHERE };
    this._resumePageIdx = null;
    Object.assign(this._offset ?? {}, { pageIdx: page, matchIdx: match - 1, wrapped: false });
    // A que estava em destaque volta à cor das outras.
    if (before.pageIdx !== -1) {
      this._eventBus.dispatch("updatetextlayermatches", {
        source: this,
        pageIndex: before.pageIdx,
      });
    }
    return true;
  }
}
