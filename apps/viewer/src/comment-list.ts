// Os comentários e as marcações de um documento, como o painel os mostra: na ordem em que se
// leem, com as respostas junto do que elas respondem. Aqui não há pdf.js nem DOM.

import { normalized, type PageRect } from "./annotation-boxes";

export type MarkKind =
  | "note"
  | "highlight"
  | "underline"
  | "strikeout"
  | "text"
  | "drawing"
  | "shape"
  | "image"
  | "insertion";

/** O nome de cada tipo, no singular e no plural. */
export const KIND_NAMES: Record<MarkKind, readonly [one: string, many: string]> = {
  note: ["Nota", "Notas"],
  highlight: ["Realce", "Realces"],
  underline: ["Sublinhado", "Sublinhados"],
  strikeout: ["Texto riscado", "Textos riscados"],
  text: ["Texto", "Textos"],
  drawing: ["Desenho", "Desenhos"],
  shape: ["Forma", "Formas"],
  image: ["Imagem", "Imagens"],
  insertion: ["Inserção", "Inserções"],
};

/** Uma anotação, como está no arquivo ou como se fez agora. */
export interface Mark {
  readonly id: string;
  /** A partir de 1. */
  readonly page: number;
  readonly kind: MarkKind;
  /** Vazio quando o arquivo não o diz. */
  readonly author: string;
  readonly date: MarkDate | null;
  /** O comentário ou, na caixa de texto, o que está escrito nela. */
  readonly text: string;
  readonly color: string | null;
  readonly rect: PageRect;
  /** Onde está o texto que ela marca. */
  readonly quads: ArrayLike<number> | null;
  /** A anotação que esta responde. */
  readonly inReplyTo?: string | null;
  /** Faz par com a de `inReplyTo`, e as duas são uma só para quem lê. */
  readonly grouped?: boolean;
  /** O parecer que esta resposta dá: "Accepted", "Completed"… */
  readonly state?: string | null;
}

export interface MarkDate {
  /** Como se mostra. */
  readonly text: string;
  /** Para ordenar. */
  readonly time: number;
}

export interface Reply {
  readonly author: string;
  readonly date: MarkDate | null;
  readonly text: string;
}

export interface Comment extends Mark {
  readonly replies: readonly Reply[];
}

/** Os pareceres que dizem algo; os outros ("None", "Unmarked") desfazem um anterior. */
const STATES: Readonly<Record<string, string>> = {
  Accepted: "Aceito",
  Rejected: "Recusado",
  Cancelled: "Cancelado",
  Completed: "Concluído",
};

/**
 * Junta cada resposta ao comentário que ela responde e os põe na ordem de leitura. `rotations`
 * é o giro que cada página traz no arquivo.
 */
export function commentsFrom(
  marks: readonly Mark[],
  rotations: ReadonlyMap<number, number> = new Map(),
): Comment[] {
  const byId = new Map(marks.map((mark) => [mark.id, mark]));
  const replies = new Map<string, Mark[]>();
  const roots: Mark[] = [];
  const known = new Map<Mark, Mark>();
  for (const mark of marks) {
    const root = rootOf(mark, byId, known);
    if (root === mark) {
      // Um parecer sozinho não diz nada: o que ele julgava foi apagado.
      if (!mark.state) roots.push(mark);
    } else if (!mark.grouped) {
      const siblings = replies.get(root.id);
      if (siblings) siblings.push(mark);
      else replies.set(root.id, [mark]);
    }
  }
  return roots
    .map((mark) => ({ ...mark, replies: repliesFrom(replies.get(mark.id) ?? []) }))
    .sort((a, b) => a.page - b.page || inReadingOrder(a, b, rotations.get(a.page) ?? 0));
}

/**
 * O começo da conversa. Num arquivo malfeito, as respostas podem fechar um círculo — e aí cada
 * uma fica por si — ou uma corrente sem fim: `known` guarda o que já se percorreu.
 */
function rootOf(mark: Mark, byId: ReadonlyMap<string, Mark>, known: Map<Mark, Mark>): Mark {
  const path = new Set<Mark>();
  let current: Mark | undefined = mark;
  let root: Mark | undefined;
  while (current && !root) {
    if (path.has(current)) {
      for (const step of path) known.set(step, step);
      return mark;
    }
    path.add(current);
    const parent: Mark | undefined = byId.get(current.inReplyTo ?? "");
    root = known.get(current) ?? (parent ? undefined : current);
    current = parent;
  }
  const found = root ?? mark;
  for (const step of path) known.set(step, found);
  return found;
}

function repliesFrom(marks: readonly Mark[]): Reply[] {
  const ordered = [...marks].sort((a, b) => (a.date?.time ?? 0) - (b.date?.time ?? 0));
  // De cada pessoa vale o último parecer.
  const verdicts = new Map(ordered.filter(({ state }) => state).map((mark) => [mark.author, mark]));
  return ordered.flatMap((mark): Reply[] => {
    const { author, date, text, state } = mark;
    if (!state) return text.trim() === "" ? [] : [{ author, date, text }];
    const name = STATES[state];
    return name && verdicts.get(author) === mark ? [{ author, date, text: name }] : [];
  });
}

/** De cima para baixo e da esquerda para a direita, com a página como ela se vê. */
function inReadingOrder(a: Mark, b: Mark, rotation: number): number {
  const [topA, leftA] = corner(a.rect, rotation);
  const [topB, leftB] = corner(b.rect, rotation);
  return topA - topB || leftA - leftB;
}

/** A distância do alto e a da esquerda, a menos de uma constante da página. */
function corner(rect: PageRect, rotation: number): [top: number, left: number] {
  const [left, bottom, right, top] = normalized(rect);
  switch (rotation) {
    case 90:
      return [left, bottom];
    case 180:
      return [bottom, -right];
    case 270:
      return [-right, -top];
    default:
      return [-top, left];
  }
}

export interface CommentFilter {
  readonly query: string;
  /** `null`, todos. */
  readonly kind: MarkKind | null;
  readonly author: string | null;
}

export const NO_FILTER: CommentFilter = { query: "", kind: null, author: null };

/** Se o comentário passa pelo filtro; o texto procurado vale em tudo o que a linha mostra. */
export function matches(comment: Comment, quote: string, filter: CommentFilter): boolean {
  if (filter.kind !== null && comment.kind !== filter.kind) return false;
  if (filter.author !== null && !authorsOf(comment).includes(filter.author)) return false;
  const query = folded(filter.query).trim();
  if (query === "") return true;
  const shown = [
    comment.text,
    quote,
    comment.author,
    KIND_NAMES[comment.kind][0],
    ...comment.replies.flatMap(({ author, text }) => [author, text]),
  ];
  return shown.some((text) => folded(text).includes(query));
}

function authorsOf(comment: Comment): string[] {
  return [comment.author, ...comment.replies.map(({ author }) => author)];
}

/** Os tipos e os autores que há para escolher no filtro. */
export function choicesIn(comments: readonly Comment[]): { kinds: MarkKind[]; authors: string[] } {
  const kinds = new Set(comments.map(({ kind }) => kind));
  const authors = new Set(comments.flatMap(authorsOf).filter((author) => author !== ""));
  return {
    kinds: (Object.keys(KIND_NAMES) as MarkKind[]).filter((kind) => kinds.has(kind)),
    authors: [...authors].sort((a, b) => a.localeCompare(b, "pt-BR")),
  };
}

function folded(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}
