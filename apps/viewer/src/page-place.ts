// O lugar de uma rolagem, contado em páginas: 2,5 é a metade da terceira. É a régua que serve a
// dois documentos de zoom e de tamanho de folha diferentes. Páginas lado a lado formam uma
// fileira, que passa de uma vez: o meio de uma fileira de duas vale uma página inteira.

/** Onde algo começa e termina ao longo da rolagem, em pixels. */
export interface Span {
  readonly start: number;
  readonly end: number;
}

/** As páginas de um documento, medidas quando se pergunta por elas. */
export interface Sheets {
  readonly count: number;
  span(index: number): Span;
}

/** Uma fileira de páginas: de `first` até antes de `next`. */
interface Row extends Span {
  readonly first: number;
  readonly next: number;
}

/** O lugar em que a rolagem está; antes da primeira página, um pouco menos que zero. */
export function placeAt(sheets: Sheets, offset: number): number {
  const { first, next, start, end } = segmentOf(sheets, rowAtOffset(sheets, offset));
  return first + ((offset - start) / (end - start)) * (next - first);
}

/** A rolagem que leva a `place`; além das pontas, segue na mesma medida. */
export function offsetOf(sheets: Sheets, place: number): number {
  const index = Math.min(Math.max(Math.floor(place), 0), sheets.count - 1);
  const { first, next, start, end } = segmentOf(sheets, rowOf(sheets, index));
  return start + ((place - first) / (next - first)) * (end - start);
}

/**
 * A rolagem que mostra o começo do documento, com a folga que há antes da primeira folha. A folha
 * que só cabe inteira em `view` pixels sem a folga fica no meio deles: quem pediu a página inteira
 * não a perde embaixo.
 */
export function startOf(sheets: Sheets, view: number): number {
  const { start, end } = rowOf(sheets, 0);
  const room = view - (end - start);
  return room < 0 || room >= start ? 0 : start - room / 2;
}

/** A fileira com o espaço até a seguinte, para a conta não saltar entre as duas. */
function segmentOf(sheets: Sheets, row: Row): Row {
  const end = row.next < sheets.count ? rowOf(sheets, row.next).start : row.end;
  return { ...row, end: Math.max(end, row.start + 1) };
}

/** A fileira que passa por `offset`, contado o espaço depois dela. */
function rowAtOffset(sheets: Sheets, offset: number): Row {
  let low = 0;
  let high = sheets.count - 1;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (sheets.span(middle).end > offset) high = middle;
    else low = middle + 1;
  }
  const row = rowOf(sheets, low);
  // No espaço entre duas, a que vem ainda não começou.
  return offset < row.start && row.first > 0 ? rowOf(sheets, row.first - 1) : row;
}

/** A fileira da página `index`. Folhas de alturas diferentes ficam centradas nela, e por isso
 * não começam juntas; as de outra fileira nunca estão à mesma altura. */
function rowOf(sheets: Sheets, index: number): Row {
  const own = sheets.span(index);
  const shares = (other: Span): boolean => other.start < own.end && other.end > own.start;
  let { start, end } = own;
  const include = (span: Span): void => {
    start = Math.min(start, span.start);
    end = Math.max(end, span.end);
  };
  let first = index;
  for (; first > 0; first -= 1) {
    const span = sheets.span(first - 1);
    if (!shares(span)) break;
    include(span);
  }
  let next = index + 1;
  for (; next < sheets.count; next += 1) {
    const span = sheets.span(next);
    if (!shares(span)) break;
    include(span);
  }
  return { first, next, start, end };
}
