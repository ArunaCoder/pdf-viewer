// O texto de um PDF anexado, página a página, como a busca no documento o lê.
//
// Quem lê é o pdf.js, num worker próprio que serve a todos os anexos da busca, um por vez: o do
// documento aberto não espera por ele, e desistir o derruba na hora, por mais longe que esteja.

import { passwordProblem } from "./assembly";
import { OPEN_OPTIONS, type PDFDocumentProxy, type PDFPageProxy, pdfjsLib } from "./pdfjs";
import { type Gap, type Reading, Refused } from "./searchable-text";

/** O texto que se guarda de um PDF; um processo de dez mil páginas cheias cabe. */
const MAX_CHARS = 32_000_000;

/** Por que a leitura para antes do fim. */
export interface Limits {
  /** A pessoa desistiu, ou digitou outra coisa: o que se leu não interessa mais. */
  cancelled: AbortSignal;
  /** O tempo acabou: vale o que já se leu. */
  expired: AbortSignal;
}

/** O que se sabe do PDF até a página em que a leitura está. */
interface Progress {
  total: number;
  readonly pages: string[];
  chars: number;
  textless: number;
  unreadable: number;
  fields: boolean;
  nested: boolean;
}

export class PdfTextReader {
  private worker: InstanceType<typeof pdfjsLib.PDFWorker> | null = null;

  /** Lê um PDF de cada vez; `Refused` quando não há dele o que buscar. */
  async read(bytes: ArrayBuffer, { cancelled, expired }: Limits): Promise<Reading> {
    this.worker ??= new pdfjsLib.PDFWorker();
    const { worker } = this;
    const task = pdfjsLib.getDocument({
      data: new Uint8Array(bytes),
      ...OPEN_OPTIONS,
      worker,
    });
    const progress: Progress = {
      total: 0,
      pages: [],
      chars: 0,
      textless: 0,
      unreadable: 0,
      fields: false,
      nested: false,
    };
    const stop = AbortSignal.any([cancelled, expired]);
    try {
      await until(
        stop,
        task.promise.then((pdf) => readPages(pdf, progress, stop)),
      );
    } catch (error) {
      if (!stop.aborted) throw refusalOf(error);
      this.close();
      cancelled.throwIfAborted();
      if (progress.pages.length === 0) throw new Refused("time");
    } finally {
      void task.destroy();
    }
    return readingOf(progress);
  }

  /** Encerra o worker; a leitura seguinte cria outro. */
  close(): void {
    this.worker?.destroy();
    this.worker = null;
  }
}

/** `work`, ou a falha assim que `signal` avisa. */
export async function until<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  let abort = (): void => undefined;
  const aborted = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
  });
  if (signal.aborted) abort();
  signal.addEventListener("abort", abort);
  try {
    return await Promise.race([aborted, work]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

async function readPages(
  pdf: PDFDocumentProxy,
  progress: Progress,
  stop: AbortSignal,
): Promise<void> {
  progress.total = pdf.numPages;
  const [{ info }, attachments] = await Promise.all([pdf.getMetadata(), pdf.getAttachments()]);
  const form = info as { IsAcroFormPresent?: unknown; IsXFAPresent?: unknown };
  // As páginas deste só dizem que ele abre em outro programa.
  if (form.IsXFAPresent === true && form.IsAcroFormPresent !== true) {
    throw new Refused("dynamic_form");
  }
  progress.nested = (attachments?.size ?? 0) > 0;
  for (let number = 1; number <= pdf.numPages && progress.chars < MAX_CHARS; number += 1) {
    // Rolar e desenhar o documento aberto passam na frente de cada página lida.
    await scheduler.postTask(() => undefined, { priority: "background" });
    if (stop.aborted) return;
    progress.pages.push(await readPage(pdf, number, progress));
  }
}

async function readPage(pdf: PDFDocumentProxy, number: number, progress: Progress) {
  let text: string;
  try {
    const page = await pdf.getPage(number);
    text = await textOf(page, MAX_CHARS - progress.chars);
    await noteAnnotations(page, progress);
    page.cleanup();
  } catch {
    progress.unreadable += 1;
    return "";
  }
  if (text.trim() === "") progress.textless += 1;
  progress.chars += text.length;
  return text;
}

type TextChunk = Awaited<ReturnType<PDFPageProxy["getTextContent"]>>;

/** O texto da página, com as quebras de linha que a busca no documento vê, até `limit`. */
async function textOf(page: PDFPageProxy, limit: number): Promise<string> {
  const chunks: ReadableStream<TextChunk> = page.streamTextContent({ disableNormalization: true });
  const reader = chunks.getReader();
  const parts: string[] = [];
  let length = 0;
  while (length < limit) {
    const { value, done } = await reader.read();
    if (done) return parts.join("");
    for (const item of value.items) {
      if (!("str" in item)) continue;
      parts.push(item.str, item.hasEOL ? "\n" : "");
      length += item.str.length;
    }
  }
  await reader.cancel(new pdfjsLib.AbortException("the text is too long"));
  return parts.join("");
}

/** O que a página traz escrito fora do texto dela, e que a busca não alcança. */
async function noteAnnotations(page: PDFPageProxy, progress: Progress): Promise<void> {
  if (progress.fields && progress.nested) return;
  for (const annotation of (await page.getAnnotations()) as AnnotationData[]) {
    progress.nested ||= annotation.subtype === "FileAttachment";
    progress.fields ||= carriesText(annotation);
  }
}

interface AnnotationData {
  subtype?: string;
  fieldType?: string;
  fieldValue?: unknown;
  contentsObj?: { str?: string };
  hasAppearance?: boolean;
}

function carriesText(annotation: AnnotationData): boolean {
  const { subtype, fieldType, fieldValue, contentsObj, hasAppearance = false } = annotation;
  switch (subtype) {
    case "Link":
    case "Popup":
      return false;
    case "Stamp":
    case "FreeText":
      return hasAppearance;
    case "Widget":
      if (fieldType === "Sig") return hasAppearance;
      return fieldType !== "Btn" && String(fieldValue ?? "").trim() !== "";
    default:
      return (contentsObj?.str ?? "").trim() !== "";
  }
}

function refusalOf(error: unknown): unknown {
  if (error instanceof Refused) return error;
  if (passwordProblem(error) !== null) return new Refused("protected");
  return new Refused(error instanceof pdfjsLib.InvalidPDFException ? "damaged" : "failed");
}

function readingOf({ total, pages, chars, ...found }: Progress): Reading {
  const read = pages.length;
  if (found.unreadable === read) throw new Refused("damaged");
  if (found.textless + found.unreadable === read && read === total) throw new Refused("no_text");
  const gaps: Gap[] = [];
  if (chars >= MAX_CHARS) gaps.push({ kind: "truncated" });
  else if (read < total) gaps.push({ kind: "unfinished", read, total });
  const { unreadable, textless } = found;
  if (unreadable > 0) gaps.push({ kind: "unreadable_pages", pages: unreadable, total });
  if (textless > 0) gaps.push({ kind: "textless_pages", pages: textless, total });
  if (found.fields) gaps.push({ kind: "fields" });
  if (found.nested) gaps.push({ kind: "nested" });
  return { pages, paged: true, gaps };
}
