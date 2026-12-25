// O sumário sem a tela: os itens na ordem em que se leem, quais estão abertos e em qual deles a
// leitura está.

import type { PagePoint } from "./page-point";

/** Um item como o pdf.js o entrega. */
export interface OutlineItem {
  title: string;
  dest: unknown;
  url: string | null;
  /** O endereço como o documento o traz: sem `url`, é outro arquivo ou um tipo que não se abre. */
  unsafeUrl?: string | undefined;
  /** Um comando do leitor, como "ir à última página" ou "imprimir". */
  action?: string | null;
  /** O arquivo anexado a que o item leva. */
  attachment?: unknown;
  bold?: boolean;
  italic?: boolean;
  /** Negativo quando o documento pede o item fechado. */
  count?: number | undefined;
  items: OutlineItem[];
}

export interface OutlineNode {
  readonly item: OutlineItem;
  readonly index: number;
  readonly parent: OutlineNode | null;
  /** A partir de 1. */
  readonly level: number;
  /** A posição entre os irmãos, a partir de 1. */
  readonly position: number;
  readonly siblings: number;
  /** O índice logo depois do último descendente. */
  end: number;
  open: boolean;
}

export function hasChildren(node: OutlineNode): boolean {
  return node.end > node.index + 1;
}

export class OutlineTree {
  readonly nodes: OutlineNode[] = [];

  constructor(items: OutlineItem[]) {
    // Sem recursão: quem escreve o PDF escolhe a profundidade.
    const levels = [{ items, at: 0, parent: null as OutlineNode | null }];
    for (let level = levels.at(-1); level; level = levels.at(-1)) {
      const { parent } = level;
      const item = level.items[level.at];
      if (!item) {
        if (parent) parent.end = this.nodes.length;
        levels.pop();
        continue;
      }
      level.at += 1;
      const node: OutlineNode = {
        item,
        index: this.nodes.length,
        parent,
        level: levels.length,
        position: level.at,
        siblings: level.items.length,
        end: this.nodes.length + 1,
        // O nível de cima aberto e os de baixo fechados, como os leitores costumam fazer.
        open: parent === null && (item.count ?? 0) >= 0,
      };
      this.nodes.push(node);
      if (item.items.length > 0) levels.push({ items: item.items, at: 0, parent: node });
    }
  }

  get hasLevels(): boolean {
    return this.nodes.some(hasChildren);
  }

  /** Os nós à vista entre `from` e `to`, sem contar o que há acima de `from`. */
  visible(from = 0, to = this.nodes.length): OutlineNode[] {
    const found: OutlineNode[] = [];
    for (let index = from; index < to; ) {
      const node = this.nodes[index];
      if (!node) break;
      found.push(node);
      index = node.open ? index + 1 : node.end;
    }
    return found;
  }

  /** Os nós que abrir `node` põe à vista. */
  below(node: OutlineNode): OutlineNode[] {
    return this.visible(node.index + 1, node.end);
  }

  setAllOpen(open: boolean): void {
    for (const node of this.nodes) node.open = open;
  }
}

/** O próprio nó ou, com ele dentro de um nível fechado, o que o esconde. */
export function nearestVisible(node: OutlineNode): OutlineNode {
  let visible = node;
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (!parent.open) visible = parent;
  }
  return visible;
}

/** Onde começa a seção de um item. */
export interface SectionStart extends PagePoint {
  readonly node: OutlineNode;
}

/**
 * Os começos na ordem do documento. De vários no mesmo ponto — o sumário que só aponta páginas
 * — fica o primeiro, e dentro dele o primeiro subitem: é o que se lê ao chegar lá.
 */
export function orderStarts(starts: readonly SectionStart[]): SectionStart[] {
  const height = ({ top }: SectionStart): number => top ?? Number.POSITIVE_INFINITY;
  const sorted = [...starts].sort((a, b) => {
    if (a.page !== b.page) return a.page - b.page;
    // No PDF a altura cresce para cima. Infinito menos infinito não é um número.
    return height(a) === height(b) ? a.node.index - b.node.index : height(b) - height(a);
  });
  const kept: SectionStart[] = [];
  for (const start of sorted) {
    const last = kept.at(-1);
    const same = last?.page === start.page && height(last) === height(start);
    if (!same || start.node.parent === last.node) kept.push(start);
  }
  return kept;
}

/**
 * A seção em leitura: a última que já começou. `reached` só é perguntado pelas que começam em
 * `page`, a página em leitura.
 */
export function currentStart(
  starts: readonly SectionStart[],
  page: number,
  reached: (start: SectionStart) => boolean,
): SectionStart | null {
  const begun = (start: SectionStart): boolean =>
    start.page < page || (start.page === page && reached(start));
  return starts.findLast(begun) ?? null;
}
