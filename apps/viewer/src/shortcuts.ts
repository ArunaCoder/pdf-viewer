// A normalização de uma tecla em combinação (`ctrl+shift+a`), para os atalhos serem uma
// tabela e não uma cadeia de `if`.

export interface KeyLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

/**
 * A combinação da tecla: modificadores em ordem fixa, tecla em minúsculas. O `?` vale pelo sinal, e
 * não pelas teclas que o escrevem: conforme o teclado, ele sai com Shift ou com AltGr, que é
 * Ctrl e Alt juntos.
 */
export function comboOf(event: KeyLike): string {
  if (event.key === "?" && event.ctrlKey === event.altKey && !event.metaKey) return "?";
  const parts: string[] = [];
  if (event.ctrlKey || event.metaKey) parts.push("ctrl");
  if (event.altKey) parts.push("alt");
  if (event.shiftKey) parts.push("shift");
  parts.push(event.key === " " ? "space" : event.key.toLowerCase());
  return parts.join("+");
}
