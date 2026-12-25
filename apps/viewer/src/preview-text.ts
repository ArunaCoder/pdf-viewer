// O texto da prévia de um `.docx` ou `.odt`, das duas formas em que a busca precisa dele: tirado
// dos blocos que o Rust mandou, para procurar sem montar nada, e tirado do que está na tela,
// para achar o lugar da ocorrência. As duas têm de dar o mesmo texto, letra por letra.
//
// Entra o que o autor escreveu. O que o app põe no lugar do que falta ("[imagem não exibida]"),
// os títulos das partes da folha e a chamada da nota ficam de fora: ninguém procura por eles, e
// a chamada partiria a frase em que está.

import type { DocumentBlock, DocumentInline, DocumentMarker, DocumentPreview } from "./ipc";

/** O hífen que só aparece na quebra da linha e os espaços sem largura, no meio das palavras. */
const INVISIBLE = /[\u00ad\u200b\u2060\ufeff]/g;

/** `text` sem os caracteres que não se veem e que esconderiam a palavra em que estão. */
export function withoutInvisible(text: string): string {
  return text.replace(INVISIBLE, "");
}

/** O texto do documento, um parágrafo por linha, na ordem em que a prévia o mostra. */
export function documentText(preview: DocumentPreview): string {
  const parts: string[] = [];
  const regions = [
    ...preview.headers,
    { blocks: preview.blocks },
    ...preview.footnotes,
    ...preview.footers,
  ];
  for (const { blocks } of regions) addBlocks(blocks, parts);
  return withoutInvisible(parts.join(""));
}

function addBlocks(blocks: readonly DocumentBlock[], parts: string[]): void {
  for (const block of blocks) {
    if (block.type === "text_box") addBlocks(block.blocks, parts);
    else if (block.type === "table") {
      for (const { cells } of block.rows) {
        for (const cell of cells) addBlocks(cell.blocks, parts);
      }
    } else {
      parts.push(markerText(block.marker), ...block.inlines.map(inlineText), "\n");
    }
  }
}

function markerText(marker: DocumentMarker | null): string {
  if (marker === null) return "";
  if (marker.kind === "unknown") return " ";
  return marker.gap === "none" ? marker.text : `${marker.text} `;
}

function inlineText(inline: DocumentInline): string {
  if (inline.type === "text") return inline.text;
  if (inline.type === "break") return "\n";
  return inline.type === "link_target" ? ` (${inline.address})` : "";
}

/** O que a prévia escreve por conta própria; vide `document-preview.ts`. */
const OWN_WORDS = ".doc-place, .doc-marker.unknown, .doc-note-call";
const PARAGRAPH = ".doc-p, .doc-heading";

/** Um trecho do texto e onde ele está na tela. */
export interface Segment {
  /** A posição do começo dele no texto. */
  readonly start: number;
  readonly node: Text;
  /** A posição do começo dele dentro do nó. */
  readonly offset: number;
  readonly length: number;
}

export interface ShownText {
  readonly text: string;
  /** Em ordem; entre um e outro só há quebras de linha. */
  readonly segments: readonly Segment[];
}

/** O texto que a prévia do documento, montada em `root`, mostra. */
export function shownText(root: ParentNode): ShownText {
  const parts: string[] = [];
  const segments: Segment[] = [];
  let length = 0;
  const add = (text: string): void => {
    parts.push(text);
    length += text.length;
  };
  for (const paragraph of root.querySelectorAll(PARAGRAPH)) {
    const walker = document.createTreeWalker(
      paragraph,
      NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
    );
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node instanceof HTMLBRElement) add("\n");
      if (!(node instanceof Text) || node.parentElement?.closest(OWN_WORDS)) continue;
      for (const { offset, text } of visibleRuns(node.data)) {
        segments.push({ start: length, node, offset, length: text.length });
        add(text);
      }
    }
    add("\n");
  }
  return { text: parts.join(""), segments };
}

/** Os trechos de `data` entre os caracteres que não se veem. */
function visibleRuns(data: string): Array<{ offset: number; text: string }> {
  const runs: Array<{ offset: number; text: string }> = [];
  let offset = 0;
  for (const text of data.split(INVISIBLE)) {
    if (text !== "") runs.push({ offset, text });
    offset += text.length + 1;
  }
  return runs;
}

/** O pedaço da tela em que está `[start, start + length)` do texto; `null` se não há nele. */
export function rangeOf(
  { segments }: ShownText,
  { index, length }: { index: number; length: number },
): Range | null {
  const first = segments[segmentAt(segments, index)];
  const last = segments[segmentAt(segments, index + length - 1)];
  if (!first || !last) return null;
  const range = document.createRange();
  range.setStart(first.node, first.offset + Math.min(index - first.start, first.length));
  range.setEnd(last.node, last.offset + Math.min(index + length - last.start, last.length));
  return range;
}

/** O último trecho que começa em `position` ou antes. */
function segmentAt(segments: readonly Segment[], position: number): number {
  let [low, high] = [0, segments.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((segments[middle]?.start ?? 0) <= position) low = middle + 1;
    else high = middle;
  }
  return Math.max(0, low - 1);
}
