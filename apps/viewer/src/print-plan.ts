// O plano da impressão: que páginas saem, de que tamanho é cada folha, onde a página cai
// nela e com que resolução é desenhada. É só conta, sem pdf.js nem DOM; quem desenha e
// chama a impressora é o `print.ts`.

import { labelOf, nearest, pagesFromText } from "./page-labels";

export interface Size {
  /** Em pontos do PDF, 72 por polegada, como todas as medidas daqui. */
  width: number;
  height: number;
}

// ── Que páginas ─────────────────────────────────────────────────────────────

/** As páginas do documento e os números que ele lhes dá. */
export interface Numbering {
  total: number;
  /** A página à vista. */
  current: number;
  labels: string[] | null;
}

export type PageScope = "all" | "current" | "range";
export type PageParity = "both" | "odd" | "even";

export interface PageChoice {
  scope: PageScope;
  /** O que foi digitado em "Intervalo"; só conta quando `scope` é `range`. */
  range: string;
  parity: PageParity;
}

/**
 * As páginas de um intervalo digitado, como `1-3, 7`, em ordem e sem repetição. Os números são
 * os do documento, os mesmos da barra, e a posição vale para o que não é número dele. Uma ponta
 * vazia vale o começo ou o fim do documento (`5-`). `null` quando não dá para entender ou
 * quando alguma página não existe.
 */
export function parsePageRange(text: string, numbering: Numbering): number[] | null {
  const pages = new Set<number>();
  for (const part of text.split(/[,;]/)) {
    const piece = part.trim();
    if (piece.length === 0) continue;
    const bounds = parseBounds(piece, numbering);
    if (bounds === null) return null;
    const [first, last] = bounds;
    for (let page = first; page <= last; page += 1) pages.add(page);
  }
  return pages.size === 0 ? null : [...pages].sort((a, b) => a - b);
}

type Bounds = [first: number, last: number];

function parseBounds(piece: string, numbering: Numbering): Bounds | null {
  const { total, current, labels } = numbering;
  const pagesOf = (text: string): number[] => nearest(pagesFromText(text, labels, total), current);
  const [single] = pagesOf(piece);
  if (single !== undefined) return [single, single];
  // O rótulo pode ter hífen ("A-1"): a faixa é a do corte que dá duas páginas.
  for (const { index } of piece.matchAll(/[-–—]/g)) {
    const from = piece.slice(0, index).trim();
    const to = piece.slice(index + 1).trim();
    if (from === "" && to === "") continue;
    const bounds = pickBounds(from === "" ? [1] : pagesOf(from), to === "" ? [total] : pagesOf(to));
    if (bounds) return bounds;
  }
  return null;
}

/** Numa numeração que recomeça, a faixa vai do primeiro número ao segundo que vem depois dele. */
function pickBounds(starts: number[], ends: number[]): Bounds | null {
  for (const first of starts) {
    const after = ends.filter((page) => page >= first);
    if (after.length > 0) return [first, Math.min(...after)];
  }
  return null;
}

/**
 * As páginas que a escolha manda imprimir; vazio quando o intervalo só tem páginas da outra
 * paridade, e `null` quando ele não vale. A paridade é a da posição: é ela que decide o que cai
 * na frente e no verso de uma folha.
 */
export function selectPages(choice: PageChoice, numbering: Numbering): number[] | null {
  if (choice.scope === "current") return [numbering.current];
  const pages =
    choice.scope === "range"
      ? parsePageRange(choice.range, numbering)
      : Array.from({ length: numbering.total }, (_, index) => index + 1);
  if (pages === null || choice.parity === "both") return pages;
  const rest = choice.parity === "odd" ? 1 : 0;
  return pages.filter((page) => page % 2 === rest);
}

/** As páginas, em ordem, juntas em faixas. */
function runsOf(pages: number[]): Bounds[] {
  const runs: Bounds[] = [];
  for (const page of pages) {
    const run = runs.at(-1);
    if (run && page === run[1] + 1) run[1] = page;
    else runs.push([page, page]);
  }
  return runs;
}

/** As páginas do jeito que se digita um intervalo, com os números do documento: `iii-2, 7`. */
export function pageListText(pages: number[], labels: string[] | null): string {
  const number = (page: number): string => labelOf(labels, page) ?? String(page);
  return runsOf(pages)
    .map(([from, to]) => (from === to ? number(from) : `${number(from)}-${number(to)}`))
    .join(", ");
}

/** Acima disto, enumerar as faixas não ajuda quem lê. */
const MAX_LISTED = 5;

/**
 * Que lugar as páginas ocupam no arquivo, em palavras: `a 5ª`, `da 5ª à 7ª e a 9ª`. É o que
 * esclarece um intervalo digitado com os números do documento.
 */
export function describePositions(pages: number[]): string {
  const [first] = pages;
  const last = pages.at(-1);
  if (first === undefined || last === undefined) return "";
  const runs = runsOf(pages);
  if (runs.length > MAX_LISTED) return `entre a ${first}ª e a ${last}ª`;
  const parts = runs.map(([from, to]) => (from === to ? `a ${from}ª` : `da ${from}ª à ${to}ª`));
  return [parts.slice(0, -1).join(", "), parts.at(-1)].filter(Boolean).join(" e ");
}

// ── A folha ─────────────────────────────────────────────────────────────────

const POINTS_PER_MM = 72 / 25.4;

/** As folhas oferecidas, em pé. */
export const PAPERS = {
  a4: { label: "A4", width: 210 * POINTS_PER_MM, height: 297 * POINTS_PER_MM },
  a3: { label: "A3", width: 297 * POINTS_PER_MM, height: 420 * POINTS_PER_MM },
  a5: { label: "A5", width: 148 * POINTS_PER_MM, height: 210 * POINTS_PER_MM },
  letter: { label: "Carta (216 × 279 mm)", width: 612, height: 792 },
  legal: { label: "Ofício (216 × 356 mm)", width: 612, height: 1008 },
} as const satisfies Record<string, Size & { label: string }>;

export type PaperName = keyof typeof PAPERS;

export function isPaperName(value: string): value is PaperName {
  return Object.hasOwn(PAPERS, value);
}

export interface SheetLayout {
  sheet: Size;
  /** Onde a página cai na folha. */
  image: Size & { left: number; top: number };
  /** Quanto a página cresce ou encolhe para caber; 1 no tamanho real. */
  scale: number;
}

/**
 * A folha de uma página já girada. Com `paper`, a folha acompanha a orientação da página, que
 * a ocupa inteira e centrada; sem ele (tamanho real), a folha é do tamanho da página.
 */
export function layoutSheet(page: Size, paper: Size | null): SheetLayout {
  if (paper === null) {
    return { sheet: page, image: { ...page, left: 0, top: 0 }, scale: 1 };
  }
  const short = Math.min(paper.width, paper.height);
  const long = Math.max(paper.width, paper.height);
  const sheet =
    page.width > page.height ? { width: long, height: short } : { width: short, height: long };
  const scale = Math.min(sheet.width / page.width, sheet.height / page.height);
  const width = page.width * scale;
  const height = page.height * scale;
  return {
    sheet,
    image: {
      width,
      height,
      left: (sheet.width - width) / 2,
      top: (sheet.height - height) / 2,
    },
    scale,
  };
}

// ── A resolução ─────────────────────────────────────────────────────────────

/** A resolução do trabalho quando o autor só autoriza impressão de baixa qualidade. */
export const LOW_RESOLUTION = 150;

/** Uma folha A0 a 150 dpi, ou uma A3 a 430: acima disso um canvas só passa de 140 MB. */
const MAX_PIXELS = 36_000_000;

/** O maior lado de canvas que o Chromium aceita desenhar. */
const MAX_SIDE = 16_384;

/**
 * Os pontos por polegada de uma página que ocupa `image` na folha. Trabalho curto sai a 300;
 * o longo cai para 200 e 150, para a espera e a memória não crescerem na mesma conta das
 * páginas; e a folha enorme fica no que um canvas comporta.
 */
export function printResolution(image: Size, pageCount: number, lowOnly: boolean): number {
  const wanted = lowOnly || pageCount > 100 ? LOW_RESOLUTION : pageCount > 20 ? 200 : 300;
  const width = image.width / 72;
  const height = image.height / 72;
  return Math.min(
    wanted,
    Math.sqrt(MAX_PIXELS / (width * height)),
    MAX_SIDE / Math.max(width, height),
  );
}

// ── O CSS das folhas ────────────────────────────────────────────────────────

export interface SheetStyles {
  /** As regras `@page`, uma por tamanho de folha. */
  css: string;
  /** O nome da folha de cada página, na ordem das páginas. */
  names: string[];
}

/** Dá a cada tamanho de folha uma página nomeada: é o que deixa um trabalho misturar A4 e A3. */
export function sheetStyles(sheets: readonly Size[]): SheetStyles {
  const bySize = new Map<string, string>();
  const names = sheets.map((sheet) => {
    const size = `${points(sheet.width)} ${points(sheet.height)}`;
    const name = bySize.get(size) ?? `sheet-${bySize.size + 1}`;
    bySize.set(size, name);
    return name;
  });
  const css = [...bySize]
    .map(([size, name]) => `@page ${name} { size: ${size}; margin: 0; }`)
    .join("\n");
  return { css, names };
}

/** Uma medida em pontos para o CSS, sem a cauda de casas decimais da conta. */
export function points(value: number): string {
  return `${Number(value.toFixed(2))}pt`;
}
