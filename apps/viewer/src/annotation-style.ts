// A cor, o tamanho e a opacidade com que se anota: o que cada ferramenta oferece e o que a
// pessoa escolheu por último, que vale para todas as abas e para a próxima vez.

import { changeSettings, settings } from "./settings";

/** O que se põe na página. */
export type AnnotationKind = "highlight" | "text" | "drawing" | "image";

/** O que ainda se escolhe em cada uma: a imagem não tem nada disso. */
export type StyledKind = Exclude<AnnotationKind, "image">;

export interface AnnotationStyle {
  color: string;
  /** O corpo da letra ou a espessura do traço. */
  size: number;
  /** De 0 a 1. Só o desenho a tem: o realce é sempre transparente, para não cobrir o texto. */
  opacity: number;
}

export interface NamedColor {
  name: string;
  value: string;
}

const INKS: readonly NamedColor[] = [
  { name: "Preto", value: "#000000" },
  { name: "Vermelho", value: "#d41111" },
  { name: "Azul", value: "#1b4fd6" },
  { name: "Verde", value: "#157a34" },
  { name: "Violeta", value: "#7c2ae8" },
];

export const COLORS: Record<StyledKind, readonly NamedColor[]> = {
  highlight: [
    { name: "Amarelo", value: "#ffec5c" },
    { name: "Verde", value: "#8ff0a4" },
    { name: "Azul", value: "#99d6ff" },
    { name: "Rosa", value: "#ffb3dc" },
    { name: "Laranja", value: "#ffc078" },
  ],
  text: INKS,
  drawing: INKS,
};

/** As cores do realce, na forma em que o pdf.js as recebe. */
export const HIGHLIGHT_COLORS = COLORS.highlight
  .map(({ name, value }) => `${name}=${value}`)
  .join(",");

/** Os limites do tamanho em cada ferramenta. */
export const SIZES: Record<StyledKind, { min: number; max: number; name: string }> = {
  highlight: { min: 8, max: 24, name: "Espessura" },
  text: { min: 8, max: 72, name: "Tamanho" },
  drawing: { min: 1, max: 20, name: "Espessura" },
};

/** O que se escolhe agora, com o seletor de cor ou a régua ainda em movimento. */
const trying: Partial<Record<StyledKind, Partial<AnnotationStyle>>> = {};

/** Com que a ferramenta anota: o escolhido por último, nesta sessão ou nas anteriores. */
export function chosenStyle(kind: StyledKind): Readonly<AnnotationStyle> {
  return { ...stored(kind), ...trying[kind] };
}

function stored(kind: StyledKind): AnnotationStyle {
  const { annotation } = settings();
  if (kind === "highlight") {
    return { color: annotation.highlightColor, size: annotation.highlightSize, opacity: 1 };
  }
  if (kind === "text") {
    return { color: annotation.textColor, size: annotation.textSize, opacity: 1 };
  }
  return {
    color: annotation.drawingColor,
    size: annotation.drawingSize,
    opacity: annotation.drawingOpacity / 100,
  };
}

/** Vale já; só fica guardado com `keepStyle`. */
export function tryStyle(kind: StyledKind, change: Partial<AnnotationStyle>): void {
  trying[kind] = { ...trying[kind], ...change };
}

/** Guarda o que se escolheu para as próximas vezes. */
export function keepStyle(kind: StyledKind): void {
  const change = trying[kind];
  if (!change) return;
  delete trying[kind];
  const { color, size, opacity } = change;
  void changeSettings({
    annotation: {
      ...(color === undefined ? {} : { [`${kind}Color`]: color.toLowerCase() }),
      ...(size === undefined ? {} : { [`${kind}Size`]: Math.round(size) }),
      ...(opacity === undefined ? {} : { drawingOpacity: Math.round(opacity * 100) }),
    },
  });
}

/** O nome da cor na paleta da ferramenta; a escolhida fora dela não tem nome. */
export function colorName(kind: StyledKind, value: string): string | null {
  const wanted = value.toLowerCase();
  return COLORS[kind].find((color) => color.value === wanted)?.name ?? null;
}

/** Os três canais de `#rrggbb`, de 0 a 255. */
export function channels(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

/** Os que a codificação do texto das anotações tem além do Latin-1. */
const EXTRA = "€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ";

/**
 * Os caracteres de `text` que a fonte padrão do PDF não tem. O arquivo os guarda, mas quem o
 * abrir em outro leitor pode não os ver na página.
 */
export function unprintable(text: string): string[] {
  const found = [...text].filter((char) => {
    const code = char.codePointAt(0) ?? 0;
    const latin = (code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff);
    return !latin && !/\s/.test(char) && !EXTRA.includes(char);
  });
  return [...new Set(found)];
}
