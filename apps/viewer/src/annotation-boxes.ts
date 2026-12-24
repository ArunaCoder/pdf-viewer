// As caixas do texto realçado. A camada de texto do pdf.js parte uma linha em vários trechos;
// aqui eles viram uma caixa por linha, que é o que o PDF guarda e o que outro leitor desenha.

/** Um retângulo na janela: `top` é menor que `bottom`. */
export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** O quanto da altura dois trechos precisam dividir para estarem na mesma linha. */
const SAME_LINE = 0.5;
/** O maior vão entre dois trechos da mesma linha, em alturas de linha: mais que isso é coluna. */
const MAX_GAP = 1.5;

/** Junta os trechos vizinhos de cada linha, na ordem em que o texto se lê. */
export function lineBoxes(boxes: readonly Box[]): Box[] {
  const lines: Box[] = [];
  for (const box of boxes) {
    if (box.right <= box.left || box.bottom <= box.top) continue;
    const last = lines.at(-1);
    if (last && continues(last, box)) {
      last.left = Math.min(last.left, box.left);
      last.top = Math.min(last.top, box.top);
      last.right = Math.max(last.right, box.right);
      last.bottom = Math.max(last.bottom, box.bottom);
    } else {
      // Um por um: as medidas do `DOMRect` são do protótipo, e a cópia por espalhamento sairia
      // vazia.
      const { left, top, right, bottom } = box;
      lines.push({ left, top, right, bottom });
    }
  }
  return lines;
}

function continues(line: Box, box: Box): boolean {
  const height = Math.min(line.bottom - line.top, box.bottom - box.top);
  const shared = Math.min(line.bottom, box.bottom) - Math.max(line.top, box.top);
  const gap = Math.max(line.left, box.left) - Math.min(line.right, box.right);
  return shared >= height * SAME_LINE && gap <= height * MAX_GAP;
}

/** Um retângulo no espaço da página, em qualquer ordem de cantos: `[x1, y1, x2, y2]`. */
export type PageRect = readonly [number, number, number, number];

/** O retângulo com os cantos na ordem do PDF: o de baixo à esquerda e o de cima à direita. */
export function normalized([x1, y1, x2, y2]: PageRect): [number, number, number, number] {
  return [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
}

/** Os `/QuadPoints` do realce: por linha, os cantos de cima e depois os de baixo. */
export function quadPoints(rects: readonly PageRect[]): number[] {
  return rects.flatMap((rect) => {
    const [left, bottom, right, top] = normalized(rect);
    return [left, top, right, top, left, bottom, right, bottom];
  });
}

/** O retângulo que contém todos. */
export function bounds(rects: readonly PageRect[]): [number, number, number, number] {
  const all = rects.map(normalized);
  return [
    Math.min(...all.map(([left]) => left)),
    Math.min(...all.map(([, bottom]) => bottom)),
    Math.max(...all.map(([, , right]) => right)),
    Math.max(...all.map(([, , , top]) => top)),
  ];
}

/** Se o ponto está em algum dos retângulos dos `/QuadPoints`. */
export function quadsContain(
  quads: ArrayLike<number>,
  [x, y]: readonly [number, number],
  slack = 0,
): boolean {
  for (let at = 0; at + 7 < quads.length; at += 8) {
    const corners = Array.from({ length: 8 }, (_, index) => quads[at + index] ?? 0);
    const xs = corners.filter((_, index) => index % 2 === 0);
    const ys = corners.filter((_, index) => index % 2 === 1);
    if (
      x >= Math.min(...xs) - slack &&
      x <= Math.max(...xs) + slack &&
      y >= Math.min(...ys) - slack &&
      y <= Math.max(...ys) + slack
    ) {
      return true;
    }
  }
  return false;
}

/**
 * O retângulo de uma imagem de `width` por `height` pixels numa página, em pontos: no tamanho
 * dela, ou reduzida para não passar de `share` da página.
 */
export function imageSize(
  image: { width: number; height: number },
  page: { width: number; height: number },
  share = 0.5,
): { width: number; height: number } {
  const points = { width: image.width * 0.75, height: image.height * 0.75 };
  const scale = Math.min(
    1,
    (page.width * share) / points.width,
    (page.height * share) / points.height,
  );
  return { width: points.width * scale, height: points.height * scale };
}
