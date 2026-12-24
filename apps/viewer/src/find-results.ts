// O que a busca achou, na ordem do documento: que páginas, onde em cada uma e o texto em volta.
//
// Uma letra só, num documento longo, passa de um milhão de ocorrências. Por isso cada uma são
// dois números, e o trecho só é montado para a que está à vista.

/** Uma ocorrência no texto da página: onde começa e quantos caracteres tem. */
export interface PageMatch {
  readonly index: number;
  readonly length: number;
}

/** A ocorrência `match` da página `page`, contadas a partir de zero. */
export interface Occurrence {
  readonly page: number;
  readonly match: number;
}

export interface Excerpt {
  readonly before: string;
  readonly match: string;
  readonly after: string;
}

interface PageResults {
  readonly page: number;
  readonly text: string;
  /** Início e tamanho de cada ocorrência, em sequência. */
  readonly matches: Uint32Array;
  /** Quantas ocorrências há nas páginas anteriores. */
  first: number;
}

export class FindResults {
  /** As páginas com ocorrência, na ordem do documento. */
  private found: PageResults[] = [];
  private changes = 0;
  private expired = false;
  private pages = 0;
  private searched = 0;
  private count = 0;

  /** Quantas ocorrências há até agora. */
  get total(): number {
    return this.count;
  }

  /** Em quantas páginas elas estão. */
  get pagesFound(): number {
    return this.found.length;
  }

  /** Se todas as páginas já foram procuradas. */
  get done(): boolean {
    return !this.expired && this.searched >= this.pages;
  }

  /** Se o que está aqui é da busca anterior, à espera da primeira página da nova. */
  get stale(): boolean {
    return this.expired;
  }

  /** Muda quando uma posição da lista deixa de valer para a mesma ocorrência. */
  get generation(): number {
    return this.changes;
  }

  /** Vem uma busca nova. O que há fica até a primeira página dela, para a lista não piscar. */
  expire(): void {
    this.expired = true;
  }

  /** Esquece tudo e espera as `pages` páginas de uma busca nova. */
  restart(pages: number): void {
    this.changes += 1;
    this.expired = false;
    this.found = [];
    this.pages = pages;
    this.searched = 0;
    this.count = 0;
  }

  /** O que a busca achou em `page`; também a página sem ocorrência conta como procurada. */
  add(page: number, text: string, matches: readonly PageMatch[]): void {
    this.searched += 1;
    if (matches.length === 0) return;
    const packed = new Uint32Array(matches.length * 2);
    matches.forEach(({ index, length }, position) => {
      packed[position * 2] = index;
      packed[position * 2 + 1] = length;
    });
    const at = lastIndexWhere(this.found, (before) => before.page < page) + 1;
    this.found.splice(at, 0, { page, text, matches: packed, first: 0 });
    this.count += matches.length;
    // As páginas chegam em ordem: só a que chegasse atrasada mexeria com as seguintes.
    if (at < this.found.length - 1) this.changes += 1;
    for (let index = at; index < this.found.length; index += 1) {
      const [previous, own] = [this.found[index - 1], this.found[index]];
      if (own) own.first = previous ? previous.first + previous.matches.length / 2 : 0;
    }
  }

  /** A ocorrência na posição `index` da lista inteira. */
  at(index: number): Occurrence | null {
    const results = this.pageOf(index);
    return results && { page: results.page, match: index - results.first };
  }

  /** A posição da ocorrência na lista inteira; -1 se ela não está nela. */
  positionOf({ page, match }: Occurrence): number {
    const results = this.found[lastIndexWhere(this.found, (one) => one.page <= page)];
    if (results?.page !== page || match < 0 || match * 2 >= results.matches.length) return -1;
    return results.first + match;
  }

  /** O trecho em volta da ocorrência na posição `index`. */
  excerptAt(index: number): Excerpt | null {
    const results = this.pageOf(index);
    if (!results) return null;
    const own = (index - results.first) * 2;
    const [start = 0, length = 0] = results.matches.subarray(own, own + 2);
    return excerpt(results.text, { index: start, length });
  }

  private pageOf(index: number): PageResults | null {
    if (index < 0 || index >= this.count) return null;
    return this.found[lastIndexWhere(this.found, ({ first }) => first <= index)] ?? null;
  }
}

/** O último índice em que `test` vale, numa lista em que ele vale do começo até um ponto. */
function lastIndexWhere<T>(list: readonly T[], test: (item: T) => boolean): number {
  let [low, high] = [0, list.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    const item = list[middle];
    if (item !== undefined && test(item)) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

// ── Trecho ──────────────────────────────────────────────────────────────────

/** Antes do termo vai pouco, para ele aparecer já na primeira linha; depois, o que couber. */
const BEFORE = 26;
const AFTER = 110;
const MATCH = 160;
/** Quanto do texto se lê para encher o trecho: os espaços repetidos somem. */
const SLACK = 3;

/** O texto em volta de `match`, cortado entre palavras e numa linha só. */
export function excerpt(text: string, { index, length }: PageMatch): Excerpt {
  const end = index + length;
  const before = tidy(text.slice(Math.max(0, index - BEFORE * SLACK), index));
  const after = tidy(text.slice(end, end + AFTER * SLACK));
  return {
    before: keepEnd(before.trimStart(), index > BEFORE * SLACK),
    match: keepStart(tidy(text.slice(index, Math.min(end, index + MATCH * SLACK))), MATCH, false),
    after: keepStart(after.trimEnd(), AFTER, end + AFTER * SLACK < text.length),
  };
}

/**
 * O pdf.js procura no texto com as letras separadas dos acentos; juntos de novo, contam e
 * aparecem como um caractere só.
 */
function tidy(text: string): string {
  return (
    text
      .normalize("NFC")
      // A metade de um caractere, que o corte ou uma fonte quebrada deixou sozinha.
      .replace(/\p{Cs}/gu, "")
      .replace(/[\p{Cc}\p{Zs}\p{Zl}\p{Zp}]+/gu, " ")
  );
}

/** O começo de `text`, com reticências se algo ficou de fora: aqui ou, com `more`, adiante. */
function keepStart(text: string, limit: number, more: boolean): string {
  if (text.length <= limit) return more ? `${text}…` : text;
  let cut = text.lastIndexOf(" ", limit);
  if (cut <= 0) cut = wholeCharacter(text, limit);
  return `${text.slice(0, cut).trimEnd()}…`;
}

function keepEnd(text: string, more: boolean): string {
  if (text.length <= BEFORE) return more ? `…${text}` : text;
  const from = text.length - BEFORE;
  const space = text.indexOf(" ", from - 1);
  // A palavra colada no termo, se for ela a comprida, é cortada no meio mesmo.
  const cut = space < 0 || space >= text.length - 1 ? wholeCharacter(text, from) : space + 1;
  return `…${text.slice(cut)}`;
}

/** O corte mais próximo de `at`, para a frente, que não separa um caractere do acento dele. */
function wholeCharacter(text: string, at: number): number {
  let cut = at;
  while (cut < text.length && /^[\p{M}\u{dc00}-\u{dfff}]/u.test(text.slice(cut, cut + 1))) cut += 1;
  return cut;
}
