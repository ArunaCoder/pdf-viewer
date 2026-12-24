// Os nomes dos documentos onde falta espaço ou onde eles se repetem, em funções puras.

/** Um nome em três pedaços: o que se corta, o que fica à vista e a extensão. */
export interface NameParts {
  start: string;
  end: string;
  extension: string;
}

/** Quantas letras do fim ficam sempre à vista. */
const TAIL = 4;

/**
 * O nome dividido para ser cortado no meio: o que distingue "NF-000114.pdf" de "NF-000115.pdf"
 * está no fim. A soma dos pedaços é o nome.
 */
export function splitName(name: string): NameParts {
  const extension = /\.pdf$/i.exec(name)?.[0] ?? "";
  const stem = name.slice(0, name.length - extension.length);
  // A letra com os acentos que vêm soltos depois dela é uma só.
  const letters = stem.match(/\P{M}\p{M}*/gu) ?? [];
  if (letters.length <= 2 * TAIL) return { start: stem, end: "", extension };
  const end = letters.slice(-TAIL).join("");
  return { start: stem.slice(0, stem.length - end.length), end, extension };
}

/** Um documento de uma lista em que os nomes podem se repetir. */
export interface Named {
  name: string;
  /** A pasta do arquivo; `null` no que não está em nenhuma. */
  folder: string | null;
}

/** Os nomes da lista; os que se repetem ganham o nome da pasta. */
export function distinctNames(documents: readonly Named[]): string[] {
  const times = new Map<string, number>();
  for (const { name } of documents) times.set(name, (times.get(name) ?? 0) + 1);
  return documents.map(({ name, folder }) => {
    const parent = folder === null ? "anexo" : lastFolder(folder);
    return times.get(name) === 1 ? name : `${name} (${parent})`;
  });
}

/** O último nome do caminho de uma pasta; na raiz da unidade, ela inteira. */
function lastFolder(folder: string): string {
  return folder.split(/[\\/]/).filter(Boolean).at(-1) ?? folder;
}

/** A pasta de um arquivo. */
export function folderOf(path: string): string {
  return path.slice(0, Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/")));
}
