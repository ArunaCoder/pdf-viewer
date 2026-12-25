import { describe, expect, it } from "vitest";

import { LinkedScroll, type ScrollPane } from "./linked-scroll";

/** Um documento de `end` páginas que conta à ligação tudo o que anda, como o pdf.js conta. */
class FakePane implements ScrollPane {
  hidden = false;
  moves = 0;
  link: LinkedScroll<FakePane> | null = null;

  constructor(
    private at: number,
    private readonly end = 20,
  ) {}

  get place(): number | null {
    return this.hidden ? null : this.at;
  }

  moveTo(place: number): void {
    const next = Math.min(Math.max(place, 0), this.end);
    if (next === this.at) return;
    this.at = next;
    this.moves += 1;
    this.link?.moved(this);
  }

  /** A pessoa rola este documento. */
  scroll(place: number): void {
    this.link?.lead(this);
    this.moveTo(place);
  }
}

function linked(first: FakePane, second: FakePane): LinkedScroll<FakePane> {
  const link = new LinkedScroll<FakePane>();
  first.link = link;
  second.link = link;
  expect(link.link(first, second)).toBe(true);
  return link;
}

describe("rolar os dois juntos", () => {
  it("guarda a diferença que havia ao ligar, para qualquer lado que se role", () => {
    const [a, b] = [new FakePane(2.25), new FakePane(4.5)];
    linked(a, b);
    a.scroll(3.25);
    expect(b.place).toBe(5.5);
    b.scroll(10);
    expect(a.place).toBe(7.75);
  });

  it("cada gesto move cada um uma vez só", () => {
    const [a, b] = [new FakePane(0), new FakePane(1)];
    linked(a, b);
    a.scroll(4);
    expect([a.moves, b.moves]).toEqual([1, 1]);
    b.scroll(9);
    expect([a.moves, b.moves]).toEqual([2, 2]);
  });

  it("o mais curto para no fim dele, e retoma a diferença quando o outro volta", () => {
    const [long, short] = [new FakePane(0), new FakePane(1, 5)];
    linked(long, short);
    long.scroll(18);
    expect(short.place).toBe(5);
    expect(long.place, "o fim de um não segura o outro").toBe(18);
    long.scroll(2);
    expect(short.place).toBe(3);
  });

  it("passar a conduzir pelo outro não move nenhum dos dois", () => {
    const [long, short] = [new FakePane(0), new FakePane(0, 5)];
    const link = linked(long, short);
    long.scroll(18);
    link.lead(short);
    link.moved(short);
    link.moved(long);
    expect([long.place, short.place]).toEqual([18, 5]);
    short.scroll(3);
    expect(long.place).toBe(3);
  });

  it("o que o levado anda sozinho não leva quem conduz", () => {
    const [a, b] = [new FakePane(0), new FakePane(0)];
    linked(a, b);
    a.scroll(6);
    b.moveTo(6.2);
    expect(a.place).toBe(6);
    a.scroll(7);
    expect(b.place).toBe(7);
  });

  it("a janela que muda de tamanho não é rolagem", () => {
    const [long, short] = [new FakePane(0), new FakePane(0, 5)];
    const link = linked(long, short);
    long.scroll(18);
    link.lead(short);
    short.link = null;
    short.moveTo(4.98);
    link.moved(short, true);
    link.moved(short);
    expect(long.place).toBe(18);
  });

  it("quem estava fora da tela alcança o outro ao voltar, e só se ele andou", () => {
    const [a, b] = [new FakePane(1), new FakePane(3)];
    const link = linked(a, b);
    b.hidden = true;
    link.appeared(b);
    a.scroll(5);
    b.hidden = false;
    expect(b.place).toBe(3);
    link.appeared(b);
    expect(b.place).toBe(7);
  });

  it("desligada, cada um rola por si, e ligar de novo parte da diferença nova", () => {
    const [a, b] = [new FakePane(1), new FakePane(1)];
    const link = linked(a, b);
    link.unlink();
    expect(link.on).toBe(false);
    b.scroll(4);
    expect(a.place).toBe(1);
    link.link(a, b);
    a.scroll(2);
    expect(b.place).toBe(5);
  });

  it("não liga com um deles fora da tela", () => {
    const [a, b] = [new FakePane(1), new FakePane(1)];
    b.hidden = true;
    const link = new LinkedScroll<FakePane>();
    expect(link.link(a, b)).toBe(false);
    expect(link.on).toBe(false);
  });

  it("segue com o documento recarregado e se desfaz quando um dos dois sai", () => {
    const [a, b, a2, c] = [new FakePane(1), new FakePane(3), new FakePane(1), new FakePane(0)];
    const link = linked(a, b);
    a2.link = link;
    link.replace(a, a2);
    link.keep([a2, b]);
    a2.scroll(4);
    expect(b.place).toBe(6);
    link.keep([c, b]);
    expect(link.on).toBe(false);
  });
});
