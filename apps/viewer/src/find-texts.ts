// O que a barra e a lista de ocorrências dizem da busca, com as mesmas palavras.

import type { FindOptions } from "./document-find";

export const FIND_OPTION_NAMES: Record<keyof FindOptions, string> = {
  caseSensitive: "Diferenciar maiúsculas",
  matchDiacritics: "Diferenciar acentos",
  entireWord: "Palavras inteiras",
  highlightAll: "Destacar todas",
};

/** O que a busca pode exigir a mais do que acha. */
export const FIND_RESTRICTIONS = ["caseSensitive", "matchDiacritics", "entireWord"] as const;

/** As exigências ligadas, pelo nome. */
export function narrowingNames(options: Readonly<FindOptions>): string[] {
  return FIND_RESTRICTIONS.filter((option) => options[option]).map(
    (option) => FIND_OPTION_NAMES[option],
  );
}

/** O aviso do documento digitalizado, para quem foi buscar nele. */
export const NO_TEXT_TO_SEARCH = "Este PDF é uma imagem: não há texto para buscar.";

/** "120 ocorrências em 4 páginas" e, com páginas por procurar, "120 ocorrências até agora…". */
export function formatCount(
  { total, pagesFound }: { total: number; pagesFound: number },
  searching: boolean,
): string {
  const matches = total === 1 ? "1 ocorrência" : `${total.toLocaleString("pt-BR")} ocorrências`;
  if (searching) return `${matches} até agora…`;
  const pages = pagesFound === 1 ? "1 página" : `${pagesFound.toLocaleString("pt-BR")} páginas`;
  return `${matches} em ${pages}`;
}
