// O texto do PDF: se há algum e como sai inteiro. Um documento digitalizado é só imagem, e nele
// a busca não acha nada por mais que a palavra esteja à vista: a interface precisa saber para
// explicar.

/** O que se usa do documento do pdf.js. */
export interface TextSource {
  readonly numPages: number;
  getPage(page: number): Promise<{ getTextContent(): Promise<{ items: readonly unknown[] }> }>;
}

interface TextItem {
  str: string;
  hasEOL?: boolean;
}

const SAMPLE = 8;

/** Até `limit` páginas espalhadas por igual no documento, com a primeira e a última. */
export function samplePages(pages: number, limit = SAMPLE): number[] {
  if (pages <= limit) return Array.from({ length: Math.max(0, pages) }, (_, index) => index + 1);
  const step = (pages - 1) / (limit - 1);
  return Array.from({ length: limit }, (_, index) => 1 + Math.round(index * step));
}

/**
 * Se alguma página da amostra tem texto. Para na primeira que tiver, que no documento comum é
 * a página 1; uma página ilegível não conta para nenhum dos lados.
 */
export async function hasText(source: TextSource): Promise<boolean> {
  for (const number of samplePages(source.numPages)) {
    try {
      const page = await source.getPage(number);
      const { items } = await page.getTextContent();
      if (items.some((item) => isText(item) && item.str.trim() !== "")) return true;
    } catch {
      // A página seguinte da amostra responde por esta.
    }
  }
  return false;
}

/**
 * O texto de todas as páginas, na ordem de leitura do PDF, com `pageBreak` entre elas. Para com
 * erro quando `signal` desiste.
 */
export async function allText(
  source: TextSource,
  signal: AbortSignal,
  pageBreak = "\n",
): Promise<string> {
  const pages: string[] = [];
  for (let number = 1; number <= source.numPages; number += 1) {
    signal.throwIfAborted();
    const page = await source.getPage(number);
    const { items } = await page.getTextContent();
    pages.push(
      items
        .filter(isText)
        .map(({ str, hasEOL }) => (hasEOL ? `${str}\n` : str))
        .join(""),
    );
  }
  // O caractere nulo que uma fonte quebrada deixa cortaria a colagem no meio.
  return pages.join(pageBreak).replaceAll("\0", "");
}

/** Os marcadores de estrutura vêm na mesma lista, sem texto. */
function isText(item: unknown): item is TextItem {
  return typeof item === "object" && item !== null && "str" in item && typeof item.str === "string";
}
