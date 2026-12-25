// O texto de um anexo para a busca, e o que dele ficou de fora. O texto daqui é também o que a
// prévia mostra a quem veio da busca: os dois têm de contar as mesmas letras.
//
// O que não se lê direito não pode virar "não está neste anexo": ou se diz que ele não foi lido
// (`Refused`), ou que foi lido só em parte (`Gap`).

import type { Breathe } from "./breather";
import type { Attachment, DocumentOmission, DocumentPreview } from "./ipc";
import { documentText, withoutInvisible } from "./preview-text";
import { decodeText } from "./text-encoding";

/** Por que um anexo não foi buscado. */
export type Refusal =
  | "image"
  | "unsupported"
  | "protected"
  | "damaged"
  | "too_large"
  | "no_text"
  | "encoding"
  /** Um formulário que só outro programa monta: as páginas dele são o aviso disso. */
  | "dynamic_form"
  /** A leitura passou do tempo. */
  | "time"
  /** A busca extraiu tudo o que pode de uma vez. */
  | "budget"
  /** A pessoa parou a busca antes. */
  | "stopped"
  | "failed";

export class Refused extends Error {
  constructor(readonly reason: Refusal) {
    super(`the attachment was not searched: ${reason}`);
  }
}

/** O que ficou de fora da busca num anexo que foi lido. */
export type Gap =
  /** Só uma parte dele foi recuperada de dentro do PDF. */
  | { kind: "damaged" }
  /** Ele passa do tamanho que se lê, e só o começo foi buscado. */
  | { kind: "truncated" }
  /** O tempo acabou depois das primeiras `read` páginas. */
  | { kind: "unfinished"; read: number; total: number }
  /** Páginas sem texto: em branco ou digitalizadas. */
  | { kind: "textless_pages"; pages: number; total: number }
  | { kind: "unreadable_pages"; pages: number; total: number }
  /** Campos preenchidos, comentários e carimbos, que a busca no documento também não lê. */
  | { kind: "fields" }
  /** O anexo tem anexos dentro dele. */
  | { kind: "nested" }
  | { kind: "left_out"; what: DocumentOmission[] }
  /** Uma palavra em parte excluída aparece com as letras de antes e as de depois. */
  | { kind: "revisions" }
  /** Trechos em outra codificação, com as letras acentuadas trocadas. */
  | { kind: "mixed_encoding" }
  /** Letras escritas por um código que não se sabe desfazer. */
  | { kind: "coded_letters" };

/** O texto de um anexo, por página quando ele as tem. */
export interface Reading {
  readonly pages: readonly string[];
  /** Se `pages` são páginas de verdade, que se podem citar pelo número. */
  readonly paged: boolean;
  readonly gaps: readonly Gap[];
}

// ── Documento ───────────────────────────────────────────────────────────────

/** O que a prévia deixa de fora sem que com isso se perca texto. */
const TEXTLESS: readonly DocumentOmission[] = ["image", "drawing"];

/** O texto de um `.docx` ou `.odt`. */
export function readDocument(preview: DocumentPreview): Reading {
  const text = documentText(preview);
  if (text.trim() === "") throw new Refused("no_text");
  const { truncated, trackedChanges, omitted } = preview.notes;
  const what = omitted.map(({ kind }) => kind).filter((kind) => !TEXTLESS.includes(kind));
  const gaps: Gap[] = [];
  if (truncated) gaps.push({ kind: "truncated" });
  if (what.length > 0) gaps.push({ kind: "left_out", what });
  if (trackedChanges) gaps.push({ kind: "revisions" });
  return { pages: [text], paged: false, gaps };
}

// ── Texto ───────────────────────────────────────────────────────────────────

type TextFormat = "plain" | "html" | "xml" | "json" | "scrambled";

type NamedFile = Pick<Attachment, "fileName" | "mimeType">;

/** O texto de um anexo do tipo texto, na codificação que a prévia reconhece. */
export async function readText(
  file: NamedFile,
  bytes: ArrayBuffer,
  breathe: Breathe,
): Promise<Reading> {
  const { text: raw, encoding } = decodeText(bytes);
  // Num texto comum não há este caractere; no UTF-16 sem a marca do começo, um a cada letra.
  if (raw.includes("\0")) throw new Refused("encoding");
  const format = formatOf(file, raw);
  if (format === "scrambled") throw new Refused("unsupported");
  const gaps: Gap[] = [];
  if (encoding === "windows-1252" && hasUtf8Letters(bytes)) gaps.push({ kind: "mixed_encoding" });
  if (format === "html") return { pages: [htmlText(raw)], paged: false, gaps };
  const text = await plainText(format, raw, breathe);
  if (CODED_LETTER.test(text)) gaps.push({ kind: "coded_letters" });
  return { pages: [text], paged: false, gaps };
}

/** Como as letras se escrevem no arquivo, pelo nome, pelo MIME e pelo começo do texto. */
function formatOf({ fileName, mimeType }: NamedFile, text: string): TextFormat {
  const extension = /\.([^.]+)$/.exec(fileName)?.[1]?.toLowerCase() ?? "";
  const mime = mimeType?.split(";")[0]?.trim().toLowerCase() ?? "";
  const start = text.slice(0, 1000).trimStart().toLowerCase();
  const is = (extensions: string[], type: string, opening: string[]): boolean =>
    extensions.includes(extension) ||
    mime.endsWith(type) ||
    opening.some((mark) => start.startsWith(mark));
  // Estes partem as linhas no meio das palavras ou escrevem os acentos por código.
  if (is(["rtf", "eml", "vcf", "ics"], "/rfc822", ["{\\rtf"])) return "scrambled";
  if (is(["html", "htm", "xhtml"], "html", ["<!doctype html", "<html"])) return "html";
  if (mime.includes("xhtml")) return "html";
  if (is(["json"], "json", [])) return "json";
  if (is(["xml", "kml", "gpx", "ofx"], "xml", ["<?xml"])) return "xml";
  return "plain";
}

/** Se há nos bytes uma letra acentuada em UTF-8, que em Windows-1252 quase nunca se escreve. */
function hasUtf8Letters(bytes: ArrayBuffer): boolean {
  const view = new Uint8Array(bytes);
  // O byte que abre as letras acentuadas do português, e o resto de uma delas.
  for (let at = view.indexOf(0xc3); at >= 0; at = view.indexOf(0xc3, at + 1)) {
    const next = view[at + 1] ?? 0;
    if (next >= 0x80 && next <= 0xbf) return true;
  }
  return false;
}

const CODED_LETTER = /\\u[0-9a-f]{4}|\\x[0-9a-f]{2}|&#(?:\d+|x[0-9a-f]+);|&[a-z]{2,8};/i;

/** Quantos caracteres se refazem por vez. */
const SLICE = 500_000;
/** O maior código de letra, para o corte não cair dentro de um. */
const LONGEST_CODE = 12;

/** O texto como se lê: as letras no lugar dos códigos, e as linhas separadas só por `\n`. */
async function plainText(
  format: Exclude<TextFormat, "html" | "scrambled">,
  raw: string,
  breathe: Breathe,
): Promise<string> {
  const letters = { plain: (slice: string) => slice, xml: xmlLetters, json: jsonLetters }[format];
  const parts: string[] = [];
  let start = 0;
  while (start < raw.length) {
    const end = wholeCodes(raw, start + SLICE);
    const slice = raw.slice(start, end).replace(/\r\n?/g, "\n");
    parts.push(withoutInvisible(letters(slice)));
    start = end;
    await breathe();
  }
  return parts.join("");
}

/** O corte em `end`, ou pouco antes, que não parte um código de letra nem uma quebra de linha. */
function wholeCodes(text: string, end: number): number {
  if (end >= text.length) return text.length;
  const code = text.slice(end - LONGEST_CODE, end).search(/[&\\\r]/);
  return code < 0 ? end : end - LONGEST_CODE + code;
}

const XML_LETTERS: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function xmlLetters(text: string): string {
  return text.replace(
    /&(?:#(\d+)|#x([0-9a-f]+)|(amp|lt|gt|quot|apos));/gi,
    (code: string, decimal?: string, hex?: string, name?: string) => {
      if (name !== undefined) return XML_LETTERS[name.toLowerCase()] ?? code;
      const point = decimal ? Number.parseInt(decimal, 10) : Number.parseInt(hex ?? "", 16);
      return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : code;
    },
  );
}

const JSON_LETTERS: Record<string, string> = { n: "\n", r: " ", t: " ", b: " ", f: " " };

function jsonLetters(text: string): string {
  return text.replace(
    /\\(?:u([0-9a-f]{4})|([^u]))/gi,
    (code: string, unit?: string, letter?: string) => {
      if (unit !== undefined) return String.fromCharCode(Number.parseInt(unit, 16));
      return letter === undefined ? code : (JSON_LETTERS[letter] ?? letter);
    },
  );
}

// ── Página da web ───────────────────────────────────────────────────────────

/** Acima disto, montar a página para tirar o texto dela pararia a tela. */
const MAX_HTML_CHARS = 2_000_000;

/** Uma imagem escrita dentro da página: comprida, e sem letra nenhuma para ler. */
const EMBEDDED_DATA = /data:[^"'()\s<>]{200,}/g;

/** Os elementos que não separam as palavras em volta deles. */
const INLINE = new Set(
  [
    ["A", "ABBR", "ACRONYM", "B", "BDI", "BDO", "BIG", "CITE", "CODE", "DATA", "DEL", "DFN"],
    ["EM", "FONT", "I", "INS", "KBD", "MARK", "NOBR", "Q", "S", "SAMP", "SMALL", "SPAN"],
    ["STRIKE", "STRONG", "SUB", "SUP", "TIME", "TT", "U", "VAR", "WBR"],
  ].flat(),
);

/** O texto que a página mostra. Ela só é interpretada: nada nela roda nem é buscado. */
function htmlText(raw: string): string {
  const source = raw.replace(EMBEDDED_DATA, "");
  if (source.length > MAX_HTML_CHARS) throw new Refused("too_large");
  const page = new DOMParser().parseFromString(source, "text/html");
  for (const silent of page.querySelectorAll("script, style, template")) silent.remove();
  const text = withoutInvisible(flatText(page.documentElement))
    // Uma volta só por intervalo: ao procurar a quebra a partir de cada espaço, um intervalo
    // comprido custaria o quadrado do tamanho dele.
    .replace(/[ \n]+/g, (gap) => (gap.includes("\n") ? "\n" : gap))
    .trim();
  if (text === "") throw new Refused("no_text");
  return text;
}

/** Desce a árvore com uma pilha própria: a página do anexo aninha o quanto quiser. */
function flatText(root: Element): string {
  const parts: string[] = [];
  const stack: Array<Node | string> = [root];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    if (typeof node === "string") parts.push(node);
    else if (node instanceof Text) parts.push(node.data.replace(/\s+/g, " "));
    else if (node instanceof Element) {
      const gap = INLINE.has(node.tagName) ? "" : "\n";
      parts.push(gap, ownText(node));
      stack.push(gap);
      for (let child = node.lastChild; child; child = child.previousSibling) stack.push(child);
    }
  }
  return parts.join("");
}

/** O que o elemento mostra sem ser texto dentro dele: o valor do campo, a imagem descrita. */
function ownText(node: Element): string {
  if (node instanceof HTMLInputElement) return node.type === "hidden" ? "" : node.value;
  return node.getAttribute("alt") ?? "";
}
