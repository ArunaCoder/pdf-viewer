// Onde a página tem fotografia, que a leitura noturna deixa como é.
//
// O pdf.js diz onde pôs cada imagem, mas nem toda imagem é fotografia: a página digitalizada, a
// assinatura e o gráfico são tinta sobre papel claro, e escurecem com o resto da página.

/** Um retângulo, em frações da largura e da altura da página como ela está na tela. */
export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

type Point = readonly [x: number, y: number];

/** O lugar de uma imagem: a caixa em volta dela e, se ela está inclinada, os cantos dela. */
export interface Region {
  box: Box;
  corners: readonly Point[] | null;
}

export const WHOLE_PAGE: Box = { left: 0, top: 0, right: 1, bottom: 1 };

/** Acima disto a página é um mosaico, e procurar fotografia nela custaria mais que desenhá-la. */
const MAX_IMAGES = 2000;
/** Quantas se examinam por página, da maior para a menor. */
const MAX_REGIONS = 40;
/** Menor que isto, em frações da página, é ícone ou marca de lista. */
const MIN_SIDE = 0.03;
/** Quanto duas partes de uma imagem podem se afastar, na conta de quem as escreveu no PDF. */
const SEAM = 0.002;
/** Quanto da caixa em volta dela a imagem ocupa, quando está de pé. */
const UPRIGHT = 0.99;

/** As imagens da página, de `places`: três cantos de cada uma, como o pdf.js os anota. */
export function imageRegions(places: ArrayLike<number>): Region[] {
  if (places.length / 6 > MAX_IMAGES) return [];
  const upright: Box[] = [];
  const tilted: Region[] = [];
  for (let at = 0; at + 6 <= places.length; at += 6) {
    const [x1 = 0, y1 = 0, x2 = 0, y2 = 0, x3 = 0, y3 = 0] = Array.from(
      { length: 6 },
      (_, index) => places[at + index],
    );
    // O quarto canto fecha o paralelogramo dos outros três.
    const corners: Point[] = [
      [x1, y1],
      [x2, y2],
      [x2 + x3 - x1, y2 + y3 - y1],
      [x3, y3],
    ];
    const box = around(corners);
    const own = Math.abs((x2 - x1) * (y3 - y1) - (x3 - x1) * (y2 - y1));
    if (own >= areaOf(box) * UPRIGHT) upright.push(box);
    else tilted.push({ box, corners });
  }
  const whole = joined(upright).map((box): Region => ({ box, corners: null }));
  return [...whole, ...tilted]
    .map(({ box, corners }) => ({ box: common(box, WHOLE_PAGE), corners }))
    .filter(({ box }) => box.right - box.left >= MIN_SIDE && box.bottom - box.top >= MIN_SIDE)
    .sort((a, b) => areaOf(b.box) - areaOf(a.box))
    .slice(0, MAX_REGIONS);
}

function around(corners: readonly Point[]): Box {
  const across = corners.map(([x]) => x);
  const down = corners.map(([, y]) => y);
  return {
    left: Math.min(...across),
    top: Math.min(...down),
    right: Math.max(...across),
    bottom: Math.max(...down),
  };
}

function areaOf({ left, top, right, bottom }: Box): number {
  return (right - left) * (bottom - top);
}

/** O que duas caixas têm em comum; sem nada em comum, uma caixa sem largura ou sem altura. */
export function common(one: Box, other: Box): Box {
  const left = Math.max(one.left, other.left);
  const top = Math.max(one.top, other.top);
  return {
    left,
    top,
    right: Math.max(left, Math.min(one.right, other.right)),
    bottom: Math.max(top, Math.min(one.bottom, other.bottom)),
  };
}

/**
 * Junta o que foi cortado em faixas ou em ladrilhos, como fazem os scanners: a imagem inteira se
 * examina uma vez, e a faixa só de céu não se separa da fotografia de que faz parte.
 */
export function joined(boxes: readonly Box[]): Box[] {
  return joinedDown(joinedDown(boxes).map(mirrored)).map(mirrored);
}

function mirrored({ left, top, right, bottom }: Box): Box {
  return { left: top, top: left, right: bottom, bottom: right };
}

/** Junta as caixas da mesma coluna em que uma começa onde a outra acaba. */
function joinedDown(boxes: readonly Box[]): Box[] {
  const columns = new Map<string, Box[]>();
  for (const box of [...boxes].sort((a, b) => a.top - b.top)) {
    const key = `${Math.round(box.left / SEAM)} ${Math.round(box.right / SEAM)}`;
    const column = columns.get(key) ?? [];
    const last = column.at(-1);
    if (last && Math.abs(box.top - last.bottom) <= SEAM) last.bottom = box.bottom;
    else column.push({ ...box });
    columns.set(key, column);
  }
  return [...columns.values()].flat();
}

/** O claro dominante, de 0 a 255, que ainda pode ser papel, mesmo amarelado ou à sombra. */
const PAPER_LIGHT = 128;
/** O que fica abaixo desta parte do claro dominante já não é papel. */
const INK = 0.7;
/** Tinta demais para uma folha escrita: a fotografia tem meios-tons por toda parte. */
const PHOTO_INK = 0.35;

/**
 * Se os pontos, em RGBA, são de uma fotografia, e não de tinta sobre papel claro. Os transparentes
 * estão fora da imagem.
 */
export function isPhoto(pixels: ArrayLike<number>): boolean {
  const lights: number[] = [];
  for (let at = 0; at + 4 <= pixels.length; at += 4) {
    const [red = 0, green = 0, blue = 0] = [pixels[at], pixels[at + 1], pixels[at + 2]];
    if (pixels[at + 3] === 255) lights.push(0.299 * red + 0.587 * green + 0.114 * blue);
  }
  if (lights.length === 0) return false;
  lights.sort((a, b) => a - b);
  const paper = lights[Math.floor(lights.length * 0.9)] ?? 0;
  if (paper < PAPER_LIGHT) return true;
  const ink = lights.findIndex((light) => light >= paper * INK);
  return ink > lights.length * PHOTO_INK;
}
