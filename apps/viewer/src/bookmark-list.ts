// Os marcadores de um documento: no máximo um por página, na ordem delas.

import type { Bookmark } from "./ipc";

/** O maior nome que o Rust guarda, em caracteres. */
export const MAX_NAME = 120;
/** Quantos marcadores o Rust guarda por documento. */
export const MAX_BOOKMARKS = 500;

/** Marca a página ou, se ela já está marcada, muda o nome. */
export function withBookmark(list: readonly Bookmark[], bookmark: Bookmark): Bookmark[] {
  return [...withoutBookmark(list, bookmark.page), bookmark].sort((a, b) => a.page - b.page);
}

export function withoutBookmark(list: readonly Bookmark[], page: number): Bookmark[] {
  return list.filter((bookmark) => bookmark.page !== page);
}

/** O nome digitado, como se guarda: uma linha, sem sobras. Vazio quando não há nome nenhum. */
export function cleanName(typed: string): string {
  const line = typed.replace(/[\p{Cc}\s]+/gu, " ").trim();
  return [...line].slice(0, MAX_NAME).join("").trim();
}
