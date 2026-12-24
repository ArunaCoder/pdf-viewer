// Os números de página do próprio documento ("i, ii, iii, 1, 2…"), que o PDF declara em
// `/PageLabels` e que são os do sumário impresso.

/**
 * Os rótulos que dizem algo além da posição, ou `null` quando repetem 1, 2, 3… ou vêm todos
 * vazios.
 */
export function usefulLabels(labels: string[] | null): string[] | null {
  if (!labels) return null;
  const plain = labels.every((label, index) => label === "" || label === String(index + 1));
  return plain ? null : labels;
}

/** O rótulo da página, ou `null` quando ela não tem um próprio. */
export function labelOf(labels: string[] | null, page: number): string | null {
  return labels?.[page - 1] || null;
}

/**
 * A página que o texto digitado indica: o rótulo do documento vence o número da posição,
 * porque é ele que a pessoa lê no papel. `null` quando não indica nenhuma.
 */
export function pageFromText(text: string, labels: string[] | null, pages: number): number | null {
  const wanted = text.trim();
  if (wanted === "") return null;
  const exact = labels?.indexOf(wanted) ?? -1;
  if (exact >= 0) return exact + 1;
  const folded = wanted.toLowerCase();
  const loose = labels?.findIndex((label) => label.toLowerCase() === folded) ?? -1;
  if (loose >= 0) return loose + 1;
  if (!/^\d+$/.test(wanted)) return null;
  const page = Number(wanted);
  return page >= 1 && page <= pages ? page : null;
}
