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
    : readRange(id, found, 0, found.size, () => false);
}

/** O documento `id` de `begin` até antes de `end`, em quantos pedidos for preciso; para antes do
 * fim quando `stopped` diz que ninguém mais o espera. */
async function readRange(
  id: number,
  { maxRange }: RangedDocument,
  begin: number,
  end: number,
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
  /** Onde cada procura parou, e quanto ela leu por último. */
  private readonly runs = new Map<number, number>();

  constructor(
    private readonly id: number,
    private readonly document: RangedDocument,
    private readonly lose: (reason: unknown) => void,
  ) {
    super(document.size, null);
  }

  /**
   * Quando o pdf.js procura algo que não está onde o arquivo diz, ele pede um pedaço de cada vez
   * e recomeça do início a cada um que chega. Por isso o que segue de onde o anterior parou vem
   * com o dobro do tamanho: com todos iguais, a procura custaria o quadrado do que ela percorre.
   */
  override requestDataRange(begin: number, end: number): void {
    let stop = end;
    // Mais de um pedaço é de quem já sabe o tamanho do que quer.
    if (end - begin <= CHUNK) {
      const length = Math.max(2 * (this.runs.get(begin) ?? 0), CHUNK);
      stop = Math.min(begin + length, this.document.size);
      this.runs.delete(begin);
      this.runs.set(stop, length);
    }
    void this.read(begin, stop);
  }

  /** O documento se foi, e com ele quem esperava as faixas. */
  override abort(): void {
    this.stopped = true;
  }

  private async read(begin: number, end: number): Promise<void> {
    try {
      const bytes = await readRange(this.id, this.document, begin, end, () => this.stopped);
      if (!this.stopped) this.onDataRange(begin, bytes);
    } catch (error) {
      this.lose(error);
    }
  }
}
