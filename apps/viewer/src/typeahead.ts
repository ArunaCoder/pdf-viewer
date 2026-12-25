// Escolher um item de uma lista digitando o começo do nome dele, como nas listas do sistema.

/** Quanto se espera a próxima letra antes de recomeçar. */
const PAUSE_MS = 600;

export class Typeahead {
  private typed = "";
  private timer = 0;

  /** Se a pessoa está no meio de um nome: o espaço, aí, é parte dele. */
  get typing(): boolean {
    return this.typed !== "";
  }

  /** O item de `labels` que o que já foi digitado, mais `letter`, escolhe; `-1` se nenhum. */
  next(letter: string, labels: readonly string[], current: number): number {
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.typed = "";
    }, PAUSE_MS);
    this.typed += letter;
    return typeaheadIndex(labels.map(plain), current, plain(this.typed));
  }
}

/** Se a tecla escreve um caractere, e não aciona um atalho. */
export function isLetter(event: KeyboardEvent): boolean {
  return event.key.length === 1 && !event.ctrlKey && !event.altKey && !event.metaKey;
}

/** Sem acento e em minúsculas: "p" acha "Página". */
export function plain(text: string): string {
  return text.trimStart().normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/**
 * O item que o texto digitado escolhe, a partir de `current`: o próximo que começa com ele.
 * Repetir a mesma letra anda entre os que começam com ela. `-1` quando nenhum começa.
 */
export function typeaheadIndex(labels: readonly string[], current: number, typed: string): number {
  const repeated = typed.length > 1 && [...typed].every((letter) => letter === typed[0]);
  const query = repeated ? (typed[0] ?? "") : typed;
  // Com uma letra, o próximo; com a palavra crescendo, o atual ainda serve.
  const from = query.length === 1 ? current + 1 : Math.max(current, 0);
  const order = labels.map((_, offset) => (from + offset) % labels.length);
  return order.find((index) => labels[index]?.startsWith(query)) ?? -1;
}
