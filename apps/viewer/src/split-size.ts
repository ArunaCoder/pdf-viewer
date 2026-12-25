// O espaço de cada documento na tela dividida: lado a lado, enquanto a janela tem largura para as
// duas páginas se lerem; mais estreita que isso, um em cima do outro, cada um com a largura toda.

/** Abaixo desta largura da janela, em pixels, os dois ficam um em cima do outro. */
export const STACK_BELOW = 960;

/** O mínimo de um documento, em pixels, ao longo da divisão. A largura é a que a página já tem na
 * menor janela com o painel de anexos aberto; a altura, algumas linhas de texto. */
export const PANE_MIN = { side: 400, stacked: 150 };

/** A fração do espaço `total` que fica com o primeiro documento quando a divisória vai a `length`
 * pixels do começo, sem deixar nenhum dos dois com menos de `min`. */
export function shareAt(length: number, total: number, min: number): number {
  const least = Math.min(min, total / 2);
  return Math.min(Math.max(length, least), total - least) / total;
}
