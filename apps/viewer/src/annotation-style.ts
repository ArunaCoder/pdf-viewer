// A cor, o tamanho e a opacidade com que se anota: o que cada ferramenta oferece e o que a
// pessoa escolheu por último, que vale para todas as abas.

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

const chosen: Record<StyledKind, AnnotationStyle> = {
  highlight: { color: "#ffec5c", size: 12, opacity: 1 },
  text: { color: "#000000", size: 14, opacity: 1 },
  drawing: { color: "#d41111", size: 3, opacity: 1 },
};

export function chosenStyle(kind: StyledKind): Readonly<AnnotationStyle> {
  return chosen[kind];
}

export function chooseStyle(kind: StyledKind, change: Partial<AnnotationStyle>): void {
  Object.assign(chosen[kind], change);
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
