// A ordem das abas, em funções puras: qual fica ativa depois de fechar a ativa, para onde vai
// o Ctrl+Tab, para onde vai a que muda de lugar, onde entra a nova e como elas voltam depois
// de uma recarga.

/**
 * A posição da aba que fica ativa depois de fechar a da posição `closed`, numa lista que
 * tinha `length` abas: a que estava à direita, ou a da esquerda quando a fechada era a
 * última. `null` quando não sobra aba.
 */
export function indexAfterClose(closed: number, length: number): number | null {
  const remaining = length - 1;
  if (remaining <= 0) return null;
  return Math.min(closed, remaining - 1);
}

/** A posição `delta` abas adiante de `current`, dando a volta nas pontas. */
export function cycleIndex(current: number, length: number, delta: number): number {
  if (length <= 0) return 0;
  return (((current + delta) % length) + length) % length;
}

/** Leva o item da posição `from` à posição `to`, ou à ponta mais perto dela. */
export function moveItem<T>(items: T[], from: number, to: number): void {
  const place = Math.min(Math.max(to, 0), items.length - 1);
  items.splice(place, 0, ...items.splice(from, 1));
}

/** O que a ordem das abas precisa saber de um documento. */
export interface TabIdentity {
  id: number;
  parentId: number | null;
}

/**
 * Onde entra a aba nova: logo depois da aba de onde ela saiu (o anexo aberto a partir de um
 * documento fica ao lado dele). O arquivo do disco fica na ordem em que foi pedido, que é a
 * dos ids: o que demorou mais para abrir não vai para o fim por isso.
 */
export function insertionIndex(info: TabIdentity, tabs: readonly TabIdentity[]): number {
  if (info.parentId !== null) {
    const parent = tabs.findIndex((tab) => tab.id === info.parentId);
    return parent < 0 ? tabs.length : parent + 1;
  }
  const later = tabs.findIndex((tab) => tab.parentId === null && tab.id > info.id);
  return later < 0 ? tabs.length : later;
}

/** As abas de antes de uma recarga: os ids, na ordem da tela, e o da que estava à frente. */
export interface SavedTabs {
  order: readonly number[];
  active: number | null;
}

/**
 * Os documentos abertos na ordem em que as abas estavam. O que não tinha aba — o que acabou
 * de abrir, ou tudo, na partida — entra pela regra de `insertionIndex`.
 */
export function restoredOrder<T extends TabIdentity>(
  documents: readonly T[],
  saved: SavedTabs,
): T[] {
  const byId = new Map(documents.map((info) => [info.id, info]));
  const tabs = saved.order.flatMap((id) => byId.get(id) ?? []);
  for (const info of documents) {
    if (!tabs.includes(info)) tabs.splice(insertionIndex(info, tabs), 0, info);
  }
  return tabs;
}
