// A ordem das abas e a que está à frente, para uma recarga devolvê-las como estavam. Os
// documentos quem guarda é o Rust; isto é só a arrumação deles na tela, e por isso mora no
// armazenamento da sessão da janela, que a recarga mantém e o fechar do app apaga.

import type { SavedTabs } from "./tab-order";

const KEY = "violeta.tabs";

const NOTHING: SavedTabs = { order: [], active: null };

export function rememberTabs(tabs: SavedTabs): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(tabs));
  } catch {
    // Sem armazenamento, a recarga traz as abas na ordem em que foram abertas.
  }
}

export function rememberedTabs(): SavedTabs {
  try {
    return parse(JSON.parse(sessionStorage.getItem(KEY) ?? "null"));
  } catch {
    return NOTHING;
  }
}

function parse(value: unknown): SavedTabs {
  if (typeof value !== "object" || value === null) return NOTHING;
  const { order, active } = value as { order?: unknown; active?: unknown };
  return {
    order: Array.isArray(order) ? order.filter((id) => typeof id === "number") : [],
    active: typeof active === "number" ? active : null,
  };
}
