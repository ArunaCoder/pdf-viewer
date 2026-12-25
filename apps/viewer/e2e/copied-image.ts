// A imagem que foi para a área de transferência, medida por quem a cola.

import type { ViewerApp } from "./app";

/** O tamanho da imagem copiada e quantos pixels dela não são do branco do papel. */
export async function copiedImage(
  app: ViewerApp,
): Promise<{ width: number; height: number; inked: number }> {
  return app.page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    const image = await createImageBitmap((await item?.getType("image/png")) as Blob);
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext("2d") as OffscreenCanvasRenderingContext2D;
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, image.width, image.height);
    let inked = 0;
    for (let at = 0; at < data.length; at += 4) {
      if ((data[at] ?? 0) < 200 || (data[at + 1] ?? 0) < 200) inked += 1;
    }
    return { width: image.width, height: image.height, inked };
  });
}
