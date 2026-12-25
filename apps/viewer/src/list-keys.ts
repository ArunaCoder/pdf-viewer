// As teclas que andam numa lista: setas, PageUp e PageDown, Home e End.

export interface ListShape {
  /** Quantos itens a lista tem. */
  count: number;
  /** Quantos itens cabem numa tela. */
  screen: number;
  /** Quantos itens há em cada linha. */
  columns?: number;
}

/**
 * O índice a que `key` leva quem está no item `from`, sem passar das pontas; `null` se a tecla
 * não anda na lista.
 */
export function listTarget(
  key: string,
  from: number,
  { count, screen, columns = 1 }: ListShape,
): number | null {
  const page = Math.max(1, Math.floor(screen / columns)) * columns;
  const targets: Record<string, number> = {
    ArrowDown: from + columns,
    ArrowUp: from - columns,
    PageDown: from + page,
    PageUp: from - page,
    Home: 0,
    End: count - 1,
    ...(columns > 1 ? { ArrowRight: from + 1, ArrowLeft: from - 1 } : {}),
  };
  const target = targets[key];
  if (target === undefined || count === 0) return null;
  return Math.min(Math.max(target, 0), count - 1);
}
