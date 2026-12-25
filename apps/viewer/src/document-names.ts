// Os nomes dos documentos onde falta espaço ou onde eles se repetem, em funções puras.

/** Até quantas letras do fim ficam à vista no nome cortado. */
const TAIL = 10;
/** Com quantas ele já basta. */
const SHORT_TAIL = 4;
/** E quantas do número comprido que termina o nome sem nada que o separe do resto. */
const NUMBER_TAIL = 6;

/** O que separa as palavras de um nome. */
const SEPARATOR = /[\s\-–—_.]/;

/**
 * Onde começa, em `text`, o trecho que acaba em `end` e é todo de separadores, ou todo de letras.
 * Letra por letra, e do fim: o nome de um anexo tem o tamanho que o autor do PDF quis, e uma
 * expressão que o procurasse a partir de cada letra custaria o quadrado dele.
 */
function runStart(text: string, end: number, separators: boolean): number {
  let start = end;
  while (start > 0 && SEPARATOR.test(text.charAt(start - 1)) === separators) start -= 1;
  return start;
}

/** A última palavra, com o que a separa da anterior; vazia quando não há nenhuma. */
function lastWord(text: string): string {
  const end = runStart(text, text.length, true);
  const start = runStart(text, end, false);
  return start === end ? "" : text.slice(runStart(text, start, true));
}

function withoutOuterSeparators(text: string): string {
  const inner = text.slice(0, runStart(text, text.length, true));
  return inner.replace(/^[\s\-–—_.]+/, "");
}

/** As letras de um texto; a que tem acentos soltos depois dela é uma só com eles. */
function lettersOf(text: string): string[] {
  return text.match(/\P{M}\p{M}*/gu) ?? [];
}

/**
 * O nome escrito para caber onde `fits` diz que cabe. O que falta primeiro é a extensão; depois,
 * o meio, porque o fim costuma ser o que distingue "ata-2025.pdf" de "ata-2026.pdf". O fim que
 * fica são palavras inteiras: um pedaço de palavra não ajuda a reconhecer nada, e então é
 * melhor mostrar mais do começo.
 */
export function fittedName(name: string, fits: (text: string) => boolean): string {
  if (fits(name)) return name;
  const stem = name.replace(/(?<=.)\.pdf$/i, "");
  if (fits(stem)) return stem;
  const tail = tailOf(stem);
  const letters = lettersOf(stem.slice(0, stem.length - tail.length));
  const end = withoutOuterSeparators(tail);
  const cutAt = (count: number): string =>
    `${withoutOuterSeparators(letters.slice(0, count).join(""))}…${end}`;
  let [least, most] = [0, letters.length];
  while (least < most) {
    const middle = Math.ceil((least + most) / 2);
    if (fits(cutAt(middle))) least = middle;
    else most = middle - 1;
  }
  return cutAt(least);
}

/** As palavras do fim que cabem no tamanho dele, com o que as separa do começo. */
function tailOf(stem: string): string {
  let tail = "";
  // Um "v2" ou um "(1)" sozinho diz pouco: leva junto a palavra anterior.
  while (lettersOf(tail).length < SHORT_TAIL) {
    const word = lastWord(stem.slice(0, stem.length - tail.length));
    const longer = word + tail;
    if (word === "" || longer.length === stem.length || lettersOf(longer).length > TAIL) break;
    tail = longer;
  }
  if (tail === "" && /\d$/.test(stem)) return lettersOf(stem).slice(-NUMBER_TAIL).join("");
  return tail;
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
