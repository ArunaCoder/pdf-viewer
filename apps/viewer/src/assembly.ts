// Montar um PDF novo a partir de outros: extrair páginas de um, juntar vários. Quem monta é o
// pdf.js; quem grava é o Rust (`src-tauri/src/assembly.rs`).
//
// Cada trabalho corre num worker próprio, e não no do documento aberto: desistir o derruba na
// hora, por mais longe que ele esteja, e a leitura do documento não espera por ele.

import type { PdfFacts } from "./assembly-notes";
import { wholeDocument } from "./document-source";
import type { DocumentInfo } from "./ipc";
import { usefulLabels } from "./page-labels";
import { OPEN_OPTIONS, type PDFDocumentProxy, pdfjsLib } from "./pdfjs";

/** Um PDF inteiro, com a senha que o abre. */
export interface Piece {
  bytes: Uint8Array;
  password: string | null;
}

/** Um documento aberto numa aba. */
export interface OpenPdf {
  pdf: PDFDocumentProxy;
  info: DocumentInfo;
  password: string | null;
  /** A página à vista. */
  page: number;
  /** Os números que o documento dá às páginas, quando não são os da posição. */
  labels: string[] | null;
  /** Se ele está na tela diferente de como o Rust o leu: preenchido ou anotado, salvo ou não. */
  isEdited: () => boolean;
}

/** O documento como está na tela: com o que se preencheu ou anotou nele, salvo ou não. */
export async function currentPiece(open: OpenPdf): Promise<Piece> {
  const { pdf, info, password, isEdited } = open;
  // O pdf.js monta o arquivo novo do que lê no original, e não do que está nos campos
  // e nas anotações.
  const bytes = isEdited() ? await pdf.saveDocument() : await wholeDocument(info.id);
  return { bytes, password };
}

/** O arquivo novo, com as páginas de `piece` cujos números, a partir de 1, estão em `pages`. */
export function extractPages(
  piece: Piece,
  pages: readonly number[],
  signal: AbortSignal,
): Promise<Uint8Array> {
  return withPdf(piece, signal, (pdf) =>
    assemble(pdf, [{ document: null, includePages: pages.map((page) => page - 1) }]),
  );
}

/** O arquivo novo, com as páginas de todos os `pieces`, na ordem deles. */
export function joinPieces(pieces: readonly Piece[], signal: AbortSignal): Promise<Uint8Array> {
  const [first, ...rest] = pieces;
  if (first === undefined) return Promise.reject(new Error("there is nothing to join"));
  return withPdf(first, signal, (pdf) =>
    assemble(pdf, [
      { document: null },
      ...rest.map(({ bytes, password }) => ({
        document: bytes,
        ...(password === null ? {} : { password }),
      })),
    ]),
  );
}

type PageInfos = Parameters<PDFDocumentProxy["extractPages"]>[0];

async function assemble(pdf: PDFDocumentProxy, infos: PageInfos): Promise<Uint8Array> {
  // O tipo do pdf.js não diz, mas o arquivo que ele não conseguiu montar volta como `null`.
  const bytes: Uint8Array | null = await pdf.extractPages(infos);
  if (bytes === null) throw new Error("pdf.js could not assemble the file");
  return bytes;
}

/** O que há em `piece`, para dizer antes o que muda ou se perde; vide `factsOf`. */
export function readFacts(piece: Piece, signal: AbortSignal): Promise<PdfFacts> {
  return withPdf(piece, signal, factsOf);
}

/** Se `error` é a falta da senha do PDF, ou a senha errada. */
export function passwordProblem(error: unknown): "missing" | "wrong" | null {
  if (!(error instanceof pdfjsLib.PasswordException)) return null;
  return error.code === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD ? "wrong" : "missing";
}

/** Abre `piece` num worker só dele, e o encerra quando `work` termina ou `signal` avisa. */
async function withPdf<T>(
  piece: Piece,
  signal: AbortSignal,
  work: (pdf: PDFDocumentProxy) => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  const worker = new pdfjsLib.PDFWorker();
  let abort = (): void => undefined;
  const aborted = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
  });
  signal.addEventListener("abort", abort);
  try {
    const { promise } = pdfjsLib.getDocument({
      data: piece.bytes,
      ...(piece.password === null ? {} : { password: piece.password }),
      ...OPEN_OPTIONS,
      worker,
    });
    return await Promise.race([aborted, promise.then(work)]);
  } finally {
    signal.removeEventListener("abort", abort);
    worker.destroy();
  }
}

interface FormInfo {
  EncryptFilterName?: unknown;
  IsAcroFormPresent?: unknown;
  IsXFAPresent?: unknown;
  IsSignaturesPresent?: unknown;
}

/** O que o documento tem que um arquivo novo muda, perde ou não pode levar. */
export async function factsOf(pdf: PDFDocumentProxy): Promise<PdfFacts> {
  // Destes dois depende se o documento pode ser usado. O que não se lê dos outros também não
  // vai para o arquivo novo.
  const [{ info }, permissions] = await Promise.all([pdf.getMetadata(), pdf.getPermissions()]);
  const [outline, attachments, labels, scripts, layers] = await Promise.all([
    pdf.getOutline().catch(() => null),
    pdf.getAttachments().catch(() => null),
    pdf.getPageLabels().catch(() => null),
    pdf.getJSActions().catch(() => null),
    pdf.getOptionalContentConfig().catch(() => null),
  ]);
  const form = info as FormInfo;
  const { ASSEMBLE, PRINT, PRINT_HIGH_QUALITY } = pdfjsLib.PermissionFlag;
  const allows = (flag: number): boolean => permissions === null || permissions.has(flag);
  const groups = layers as Iterable<[string, { visible: boolean }]> | null;
  return {
    pages: pdf.numPages,
    encrypted: typeof form.EncryptFilterName === "string",
    canAssemble: allows(ASSEMBLE),
    canPrint: allows(PRINT) && allows(PRINT_HIGH_QUALITY),
    dynamicForm: form.IsXFAPresent === true && form.IsAcroFormPresent !== true,
    fields: form.IsAcroFormPresent === true,
    scripts: scripts !== null && scripts.size > 0,
    signed: form.IsSignaturesPresent === true,
    attachments: attachments?.size ?? 0,
    outline: outline !== null && outline.length > 0,
    ownNumbers: usefulLabels(labels) !== null,
    hiddenLayers: groups !== null && [...groups].some(([, { visible }]) => !visible),
  };
}
