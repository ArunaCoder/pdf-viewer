// As abas contadas ao Rust a cada mudança: é ele quem as devolve, depois de uma recarga ou na
// próxima vez que o app abrir.

import { setTabs } from "./ipc";
import type { SavedTabs } from "./tab-order";

let known = "";
let sending = Promise.resolve();

export function rememberTabs(tabs: SavedTabs): void {
  const text = JSON.stringify(tabs);
  if (text === known) return;
  known = text;
  // Uma de cada vez: o Rust as atende em paralelo, e a mais velha poderia ser a última. A
  // falha custa a ordem das abas numa recarga, e não atrapalha a leitura.
  sending = sending.then(() => setTabs(tabs)).catch(() => undefined);
}
