// O que está pintado na tela, ponto por ponto: a prova do que nenhum estilo computado diz.

import type { ViewerApp } from "./app";
import type { Rect } from "./pdf";

export type Pixel = [red: number, green: number, blue: number];

/**
 * Os pontos de cada trecho da janela, de cima para baixo e da esquerda para a direita. Todos
 * saem da mesma captura, e portanto do mesmo quadro.
 */
export async function pixelsAt(app: ViewerApp, clips: Rect[]): Promise<Pixel[][]> {
  const image = await app.page.screenshot();
  const read = await app.page.evaluate(
    async ({ data, clips }) => {
      const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes]));
      const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
      if (!context) throw new Error("no 2d context");
      context.drawImage(bitmap, 0, 0);
      return clips.map(({ x, y, width, height }) => {
        let channels = "";
        for (const value of context.getImageData(x, y, width, height).data) {
          channels += String.fromCharCode(value);
        }
        // Num texto só: uma lista por ponto levaria segundos para sair do navegador.
        return btoa(channels);
      });
    },
    { data: image.toString("base64"), clips },
  );
  return read.map((text) => {
    const channels = Buffer.from(text, "base64");
    return Array.from({ length: channels.length / 4 }, (_, index): Pixel => {
      const [red = 0, green = 0, blue = 0] = channels.subarray(index * 4, index * 4 + 3);
      return [red, green, blue];
    });
  });
}

/** A maior diferença de um canal entre dois trechos do mesmo tamanho. */
export function difference(some: readonly Pixel[], others: readonly Pixel[]): number {
  if (some.length !== others.length) return 255;
  let most = 0;
  for (const [index, pixel] of some.entries()) {
    for (const [at, channel] of pixel.entries()) {
      most = Math.max(most, Math.abs(channel - (others[index]?.[at] ?? 0)));
    }
  }
  return most;
}

export function luminance(pixel: Pixel): number {
  const [red = 0, green = 0, blue = 0] = pixel.map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/** O ponto mais escuro e o mais claro. */
export function extremes(pixels: readonly Pixel[]): { darkest: Pixel; brightest: Pixel } {
  const sorted = [...pixels].sort((a, b) => luminance(a) - luminance(b));
  return { darkest: sorted[0] ?? [0, 0, 0], brightest: sorted.at(-1) ?? [255, 255, 255] };
}

/** A razão de contraste entre o ponto mais claro e o mais escuro: a letra e o fundo dela. */
export function contrastIn(pixels: readonly Pixel[]): number {
  const { darkest, brightest } = extremes(pixels);
  return (luminance(brightest) + 0.05) / (luminance(darkest) + 0.05);
}
