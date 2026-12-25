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

/** O número da página como a barra o mostra: `6` ou, com rótulo próprio, `2 (6 de 10)`. */
export function pageName(labels: string[] | null, page: number, pages: number): string {
  const label = labelOf(labels, page) ?? String(page);
  return label === String(page) ? label : `${label} (${page} de ${pages})`;
}

/** O que o leitor de tela diz de quem mudou de página: `Página 6 de 10`, `Página 2 (6 de 10)`. */
export function spokenPage(labels: string[] | null, page: number, pages: number): string {
  const name = pageName(labels, page, pages);
  return name === String(page) ? `Página ${page} de ${pages}` : `Página ${name}`;
}

/**
 * As páginas que o texto digitado indica: o rótulo do documento vence o número da posição,
 * porque é ele que a pessoa lê no papel. É mais de uma quando a numeração recomeça — a de um
 * anexo, por exemplo.
 */
export function pagesFromText(text: string, labels: string[] | null, pages: number): number[] {
  const wanted = text.trim();
  if (wanted === "") return [];
  const named = (matches: (label: string) => boolean): number[] =>
    (labels ?? []).flatMap((label, index) => (matches(label) ? [index + 1] : []));
  const exact = named((label) => label === wanted);
  if (exact.length > 0) return exact;
  const folded = wanted.toLowerCase();
  const loose = named((label) => label.toLowerCase() === folded);
  if (loose.length > 0) return loose;
  const position = /^\d+$/.test(wanted) ? Number(wanted) : 0;
  return position >= 1 && position <= pages ? [position] : [];
}

/** Das páginas que o texto indica, a mais próxima de `near`; `null` quando não indica nenhuma. */
export function pageFromText(
  text: string,
  labels: string[] | null,
  pages: number,
  near: number,
): number | null {
  return nearest(pagesFromText(text, labels, pages), near)[0] ?? null;
}

/** As páginas em ordem de distância de `near`. */
export function nearest(pages: number[], near: number): number[] {
  return pages.toSorted((a, b) => Math.abs(a - near) - Math.abs(b - near));
}
