// De onde o pdf.js lê o documento: dos bytes, que vêm todos de uma vez, ou, no PDF de centenas de
// megabytes, das faixas que ele pede à medida que precisa. Assim a primeira página não espera o
// arquivo inteiro, e ele não ocupa a memória outra vez aqui. Quem escolhe é o Rust.

import { documentBytes, documentRange, type RangedDocument } from "./ipc";
import { pdfjsLib } from "./pdfjs";

type PdfSource = Pick<
  NonNullable<Parameters<typeof pdfjsLib.getDocument>[0]>,
  "data" | "range" | "rangeChunkSize" | "disableAutoFetch" | "disableStream"
>;

export interface DocumentSource {
  /** O tamanho do documento, em bytes. */
  readonly size: number;
  /** O que o `getDocument` precisa para ler dele. */
  readonly parameters: PdfSource;
  /** Falha com o motivo quando uma faixa não vem: o pdf.js esperaria por ela para sempre. */
  readonly lost: Promise<never>;
}

/** O pedaço em que o pdf.js divide o arquivo, em bytes: cada faixa é de um ou mais, inteiros. */
const CHUNK = 64 * 1024;

/** Ler estes bytes, que ninguém pediu, custa menos do que mais um pedido. */
const GAP = 256 * 1024;

/** Quantos pedidos se fazem ao mesmo tempo; os outros esperam, e os vizinhos vão juntos. */
const MAX_READING = 12;

/** Quantas leituras se acompanham ao mesmo tempo: a página à vista, a busca, as miniaturas… */
const MAX_RUNS = 8;

/** Um trecho do arquivo, de `begin` até antes de `end`. */
interface Span {
  readonly begin: number;
  readonly end: number;
}

/** Uma leitura que avança pelo arquivo. */
interface Run {
  /** Até onde ela foi. */
  readonly end: number;
  /** Quanto se leu da última vez. */
  readonly length: number;
  /** Se ela pede um pedaço de cada vez, sem dizer onde acaba. */
  readonly searching: boolean;
}

export async function openSource(id: number): Promise<DocumentSource> {
  const found = await documentBytes(id);
  if (found instanceof ArrayBuffer) {
    return {
      size: found.byteLength,
      parameters: { data: new Uint8Array(found) },
      lost: new Promise(() => undefined),
    };
  }
  let lose = (_reason: unknown): void => undefined;
  const lost = new Promise<never>((_, reject) => {
    lose = reject;
  });
  lost.catch(() => undefined);
  return {
    size: found.size,
    parameters: {
      range: new RangeReader(id, found, lose),
      rangeChunkSize: CHUNK,
      // Só o que ele pede, e nada adiantado.
      disableAutoFetch: true,
      disableStream: true,
    },
    lost,
  };
}

/** Os bytes do documento inteiro, seja qual for o tamanho dele. */
export async function wholeDocument(id: number): Promise<Uint8Array> {
  const found = await documentBytes(id);
  return found instanceof ArrayBuffer
    ? new Uint8Array(found)
    : readSpan(id, found, { begin: 0, end: found.size }, () => false);
}

/** O trecho do documento `id`, em quantos pedidos for preciso; para antes do fim quando `stopped`
 * diz que ninguém mais o espera. */
async function readSpan(
  id: number,
  { maxRange }: RangedDocument,
  { begin, end }: Span,
  stopped: () => boolean,
): Promise<Uint8Array> {
  if (end - begin <= maxRange) return new Uint8Array(await documentRange(id, begin, end));
  const bytes = new Uint8Array(end - begin);
  for (let at = begin; at < end && !stopped(); at += maxRange) {
    const part = await documentRange(id, at, Math.min(at + maxRange, end));
    bytes.set(new Uint8Array(part), at - begin);
  }
  return bytes;
}

/** Entrega ao pdf.js as faixas do documento `id`. */
class RangeReader extends pdfjsLib.PDFDataRangeTransport {
  private stopped = false;
  /** O que falta ler, na ordem em que se pediu. */
  private waiting: Span[] = [];
  private reading = 0;
  /** Da mais recente para a mais antiga. */
  private runs: Run[] = [];

  constructor(
    private readonly id: number,
    private readonly document: RangedDocument,
    private readonly lose: (reason: unknown) => void,
  ) {
    super(document.size, null);
  }

  /**
   * O pdf.js pede cada coisa quando dá pela falta dela, e espera. Quem avança pelo arquivo — a
   * busca, as páginas em ordem, a conta delas — recebe por isso cada vez mais adiante, até o
   * máximo de um pedido. A procura do que não está onde o arquivo diz não tem esse máximo: ela
   * recomeça do início a cada pedaço, e com todos iguais custaria o quadrado do que percorre.
   */
  override requestDataRange(begin: number, end: number): void {
    const { size, maxRange } = this.document;
    const before = this.runs.find((run) => begin >= run.end && begin <= run.end + GAP);
    const searching =
      end - begin <= CHUNK && (!before || (before.searching && before.end === begin));
    const most = searching ? size : maxRange - (maxRange % CHUNK);
    const length = Math.max(end - begin, CHUNK, Math.min(2 * (before?.length ?? 0), most));
    const stop = Math.min(begin + length, size);
    const others = this.runs.filter((run) => run !== before);
    this.runs = [{ end: stop, length, searching }, ...others].slice(0, MAX_RUNS);
    this.waiting.push({ begin, end: stop });
    if (this.reading < MAX_READING) void this.readNext();
  }

  /** O documento se foi, e com ele quem esperava as faixas. */
  override abort(): void {
    this.stopped = true;
    this.waiting = [];
  }

  private async readNext(): Promise<void> {
    this.reading += 1;
    for (let spans = this.takeNearby(); spans.length > 0; spans = this.takeNearby()) {
      await this.read(spans);
    }
    this.reading -= 1;
  }

  /**
   * Tira da espera o trecho mais antigo e os que cabem no mesmo pedido que ele. Ao abrir, o pdf.js
   * pede de uma vez a descrição de todas as páginas: uma a uma, milhares delas demorariam mais do
   * que o arquivo inteiro.
   */
  private takeNearby(): Span[] {
    const [oldest, ...waiting] = this.waiting;
    if (!oldest) return [];
    const nearby = [oldest];
    let { begin, end } = oldest;
    this.waiting = waiting.filter((span) => {
      const from = Math.min(begin, span.begin);
      const to = Math.max(end, span.end);
      const apart = span.begin > end + GAP || span.end < begin - GAP;
      if (apart || to - from > this.document.maxRange) return true;
      [begin, end] = [from, to];
      nearby.push(span);
      return false;
    });
    return nearby;
  }

  private async read(spans: Span[]): Promise<void> {
    const begin = Math.min(...spans.map((span) => span.begin));
    const end = Math.max(...spans.map((span) => span.end));
    try {
      const all = await readSpan(this.id, this.document, { begin, end }, () => this.stopped);
      for (const span of spans) {
        if (this.stopped) return;
        // O pdf.js fica com os bytes que recebe: cada trecho vai no seu próprio pedaço da memória.
        const own = spans.length === 1 ? all : all.slice(span.begin - begin, span.end - begin);
        this.onDataRange(span.begin, own);
      }
    } catch (error) {
      this.lose(error);
    }
  }
}
