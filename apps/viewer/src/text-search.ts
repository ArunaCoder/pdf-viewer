// Procurar um termo em textos soltos, sem documento aberto. Quem procura é o buscador do pdf.js,
// o mesmo da busca no documento: acento, caixa, hífen no fim da linha e palavra inteira valem
// igual nos dois lugares sem que nada disso se repita aqui.

import type { Breathe } from "./breather";
import type { FindOptions } from "./document-find";
import type { PageMatch } from "./find-results";
import { viewerLib } from "./pdfjs";

/** O que se procura, com o que a pessoa exige das ocorrências. */
export interface Term {
  readonly query: string;
  readonly options: Readonly<Omit<FindOptions, "highlightAll">>;
}

/**
 * Um texto longo é procurado em pedaços. Cada um leva um pouco do que vem antes, para a palavra
 * inteira ver o que está colado nela, e do que vem depois, para a ocorrência na emenda caber.
 */
const PIECE = 50_000;
const BEFORE = 100;
const AFTER = 4_000;

interface Piece {
  page: number;
  /** Onde começam as ocorrências que são deste pedaço, e não do vizinho. */
  start: number;
  end: number;
}

/** Quantas páginas o buscador tem para procurar; ele começa sempre da primeira. */
class PieceLinks extends viewerLib.PDFLinkService {
  constructor(
    eventBus: InstanceType<typeof viewerLib.EventBus>,
    private readonly pieces: number,
  ) {
    super({ eventBus });
  }

  override get pagesCount(): number {
    return this.pieces;
  }

  override get page(): number {
    return 1;
  }

  override set page(_: number) {
    // Não há documento na tela para rolar.
  }
}

/** O buscador do pdf.js, de quem se tira o que ele achou num pedaço assim que ele o termina. */
class PieceFinder extends viewerLib.PDFFindController {
  /** As ocorrências do pedaço `index`, em posições do texto dele sem as quebras de linha. */
  take(index: number): PageMatch[] {
    const starts: number[] | undefined = this._pageMatches?.[index];
    const lengths: number[] = this._pageMatchesLength?.[index] ?? [];
    // Lido antes da hora, um pedaço com o termo passaria por um sem ele.
    if (!starts) throw new Error(`pdf.js has not searched piece ${index} yet`);
    // Um texto em que tudo é ocorrência ocuparia muitas vezes o tamanho dele.
    this._pageMatches?.splice(index, 1, []);
    this._pageMatchesLength?.splice(index, 1, []);
    this._pageContents[index] = "";
    this._pageDiffs[index] = null;
    return starts.map((start, at) => ({ index: start, length: lengths[at] ?? 0 }));
  }
}

/**
 * Procura `term` em `pages` e entrega as ocorrências de cada página, em ordem e em posições do
 * próprio texto; uma página comprida é entregue em partes. Para com erro quando `signal` desiste.
 */
export function searchPages(
  pages: readonly string[],
  { query, options }: Term,
  { signal, breathe }: { signal: AbortSignal; breathe: Breathe },
  found: (page: number, matches: PageMatch[]) => void,
): Promise<void> {
  const pieces = piecesOf(pages);
  const eventBus = new viewerLib.EventBus();
  // Uma página a mais que os pedaços: quando o buscador a pede, já procurou em todos.
  const links = new PieceLinks(eventBus, pieces.length + 1);
  const finder = new PieceFinder({ eventBus, linkService: links });

  const deliver = (index: number): void => {
    const piece = pieces[index];
    if (!piece) return;
    const offset = Math.max(0, piece.start - BEFORE);
    const matches = countingBreaks(textOf(pages[piece.page] ?? "", piece), finder.take(index))
      .map((match) => ({ ...match, index: offset + match.index }))
      .filter((match) => match.index >= piece.start && match.index < piece.end);
    if (matches.length > 0) found(piece.page, matches);
  };

  return new Promise((resolve, reject) => {
    const next = async (number: number) => {
      await breathe();
      signal.throwIfAborted();
      deliver(number - 2);
      const piece = pieces[number - 1];
      if (piece) return pageOf(pages[piece.page] ?? "", piece);
      resolve();
      return never();
    };
    const getPage = (number: number) =>
      next(number).catch((error: unknown) => {
        reject(error);
        return never();
      });
    // Do documento, o buscador só usa isto.
    finder.setDocument({ getPage } as unknown as Parameters<typeof finder.setDocument>[0]);
    eventBus.dispatch("find", {
      source: null,
      // O tipo vazio, de quem está digitando, esperaria antes de começar.
      type: "again",
      query: query.trim(),
      ...options,
      highlightAll: false,
      findPrevious: false,
    });
  });
}

/** Sem resposta, o buscador para onde está, e vai embora com o que tinha. */
function never(): Promise<never> {
  return new Promise(() => undefined);
}

function piecesOf(pages: readonly string[]): Piece[] {
  return pages.flatMap((text, page) =>
    Array.from({ length: Math.ceil(text.length / PIECE) }, (_, index) => ({
      page,
      start: index * PIECE,
      end: Math.min((index + 1) * PIECE, text.length),
    })),
  );
}

function textOf(page: string, { start, end }: Piece): string {
  return page.slice(Math.max(0, start - BEFORE), end + AFTER);
}

/** O pedaço como o pdf.js entrega o texto de uma página. */
function pageOf(page: string, piece: Piece) {
  // Num PDF todo espaço já chega como o comum, que é o único que o buscador reconhece.
  const str = textOf(page, piece).replace(/[^\S\n]/g, " ");
  return { getTextContent: async () => ({ items: [{ str, hasEOL: false }] }) };
}

/**
 * O buscador dá as posições sem contar as quebras de linha, que na página desenhada não são
 * letra nenhuma; aqui elas voltam à conta. `matches` vem em ordem.
 */
function countingBreaks(text: string, matches: PageMatch[]): PageMatch[] {
  let breaks = 0;
  let next = text.indexOf("\n");
  const placeOf = (position: number): number => {
    while (next >= 0 && next - breaks <= position) {
      breaks += 1;
      next = text.indexOf("\n", next + 1);
    }
    return position + breaks;
  };
  return matches.map(({ index, length }) => {
    const start = placeOf(index);
    return { index: start, length: placeOf(index + length - 1) + 1 - start };
  });
}
