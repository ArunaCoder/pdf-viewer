import { describe, expect, it } from "vitest";

import {
  currentStart,
  nearestVisible,
  type OutlineItem,
  type OutlineNode,
  OutlineTree,
  orderStarts,
  type SectionStart,
} from "./outline-tree";

function item(title: string, items: OutlineItem[] = [], count?: number): OutlineItem {
  return { title, dest: null, url: null, items, count };
}

const titles = (nodes: OutlineNode[]) => nodes.map((node) => node.item.title);

/** 1 (1.1 (1.1.1), 1.2), 2, 3 (3.1). */
function manual(): OutlineTree {
  return new OutlineTree([
    item("1", [item("1.1", [item("1.1.1")]), item("1.2")]),
    item("2"),
    item("3", [item("3.1")], -1),
  ]);
}

function node(tree: OutlineTree, title: string): OutlineNode {
  const found = tree.nodes.find(({ item }) => item.title === title);
  if (!found) throw new Error(`missing ${title}`);
  return found;
}

describe("OutlineTree", () => {
  it("abre o nível de cima, menos o que o documento pede fechado", () => {
    expect(titles(manual().visible())).toEqual(["1", "1.1", "1.2", "2", "3"]);
  });

  it("diz o nível e a posição de cada item entre os irmãos", () => {
    const { level, position, siblings, parent } = node(manual(), "1.2");
    expect({ level, position, siblings, parent: parent?.item.title }).toEqual({
      level: 2,
      position: 2,
      siblings: 2,
      parent: "1",
    });
  });

  it("reabrir um item devolve o que estava aberto dentro dele", () => {
    const tree = manual();
    node(tree, "1.1").open = true;
    node(tree, "1").open = false;
    expect(titles(tree.visible())).toEqual(["1", "2", "3"]);
    expect(titles(tree.below(node(tree, "1")))).toEqual(["1.1", "1.1.1", "1.2"]);
  });

  it("abre e fecha tudo", () => {
    const tree = manual();
    tree.setAllOpen(true);
    expect(tree.visible()).toHaveLength(7);
    tree.setAllOpen(false);
    expect(titles(tree.visible())).toEqual(["1", "2", "3"]);
  });

  it("o item escondido é representado pelo nível fechado mais alto acima dele", () => {
    const tree = manual();
    expect(nearestVisible(node(tree, "1.1.1")).item.title).toBe("1.1");
    node(tree, "1").open = false;
    expect(nearestVisible(node(tree, "1.1.1")).item.title).toBe("1");
    expect(nearestVisible(node(tree, "2")).item.title).toBe("2");
  });

  it("aguenta um sumário de profundidade absurda", () => {
    let deep = item("fundo");
    for (let depth = 0; depth < 50_000; depth += 1) deep = item("nível", [deep]);
    const tree = new OutlineTree([deep]);
    expect(tree.nodes).toHaveLength(50_001);
    expect(tree.nodes[0]?.end).toBe(50_001);
  });
});

describe("seção em leitura", () => {
  const tree = manual();
  const start = (title: string, page: number, top: number | null = null): SectionStart => ({
    node: node(tree, title),
    page,
    left: null,
    top,
  });
  const current = (starts: SectionStart[], page: number, line = Number.NEGATIVE_INFINITY) =>
    currentStart(orderStarts(starts), page, ({ top }) => (top ?? 800) >= line)?.node.item.title;

  it("é a última que começou antes do ponto em que se lê", () => {
    const starts = [start("1", 2, 700), start("1.2", 2, 300), start("2", 5, 700)];
    expect(current(starts, 1), "antes da primeira não há seção").toBeUndefined();
    expect(current(starts, 2, 500)).toBe("1");
    expect(current(starts, 2, 200)).toBe("1.2");
    expect(current(starts, 4)).toBe("1.2");
    expect(current(starts, 9)).toBe("2");
  });

  it("segue a ordem do documento, e não a do sumário", () => {
    expect(current([start("3", 1), start("1", 6), start("2", 3)], 4)).toBe("2");
  });

  it("de várias que só apontam a mesma página, fica a primeira e o que há dentro dela", () => {
    const starts = [start("1", 3), start("1.1", 3), start("1.2", 3), start("2", 3)];
    expect(current(starts, 3)).toBe("1.1");
  });

  it("o alto da página vem antes de qualquer ponto dela", () => {
    expect(current([start("1.2", 3, 400), start("1.1", 3)], 3, 500)).toBe("1.1");
  });
});
