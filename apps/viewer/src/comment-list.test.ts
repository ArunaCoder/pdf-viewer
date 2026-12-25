import { describe, expect, it } from "vitest";

import { choicesIn, commentsFrom, type Mark, matches, NO_FILTER } from "./comment-list";
import { quoteUnder, type TextPiece, wordsOf } from "./comment-quotes";

let next = 0;
function mark(fields: Partial<Mark> = {}): Mark {
  next += 1;
  return {
    id: `${next}R`,
    page: 1,
    kind: "note",
    author: "Ana",
    date: null,
    text: "",
    color: null,
    rect: [0, 0, 10, 10],
    quads: null,
    ...fields,
  };
}

const at = (time: number) => ({ text: String(time), time });

describe("a ordem dos comentários", () => {
  it("é a da leitura: página, de cima para baixo, da esquerda para a direita", () => {
    const marks = [
      mark({ id: "p2", page: 2 }),
      mark({ id: "embaixo", rect: [0, 100, 10, 110] }),
      mark({ id: "alto direita", rect: [300, 700, 310, 710] }),
      mark({ id: "alto esquerda", rect: [50, 700, 60, 710] }),
    ];
    expect(commentsFrom(marks).map(({ id }) => id)).toEqual([
      "alto esquerda",
      "alto direita",
      "embaixo",
      "p2",
    ]);
  });

  it("segue a página como ela se vê quando o arquivo a traz girada", () => {
    // Numa página girada 90°, a borda esquerda dela é o alto da tela.
    const marks = [
      mark({ id: "segundo", rect: [400, 10, 410, 20] }),
      mark({ id: "primeiro", rect: [20, 600, 30, 610] }),
    ];
    expect(commentsFrom(marks, new Map([[1, 90]])).map(({ id }) => id)).toEqual([
      "primeiro",
      "segundo",
    ]);
    expect(commentsFrom(marks, new Map([[1, 270]])).map(({ id }) => id)).toEqual([
      "segundo",
      "primeiro",
    ]);
  });
});

describe("as respostas", () => {
  it("ficam com o começo da conversa, da mais antiga à mais nova, mesmo a resposta de resposta", () => {
    const marks = [
      mark({ id: "r2", inReplyTo: "r1", text: "Feito", author: "Ana", date: at(3) }),
      mark({ id: "r1", inReplyTo: "raiz", text: "Trocar o valor", author: "Bia", date: at(2) }),
      mark({ id: "raiz", text: "Conferir", date: at(1) }),
    ];
    const comments = commentsFrom(marks);
    expect(comments.map(({ id }) => id)).toEqual(["raiz"]);
    expect(comments[0]?.replies.map(({ author, text }) => `${author}: ${text}`)).toEqual([
      "Bia: Trocar o valor",
      "Ana: Feito",
    ]);
  });

  it("o parecer vira texto, e de cada pessoa vale o último", () => {
    const comments = commentsFrom([
      mark({ id: "raiz" }),
      mark({ inReplyTo: "raiz", state: "Rejected", author: "Bia", date: at(1) }),
      mark({ inReplyTo: "raiz", state: "Completed", author: "Bia", date: at(2) }),
      mark({ inReplyTo: "raiz", state: "Accepted", author: "Caio", date: at(1) }),
      mark({ inReplyTo: "raiz", state: "None", author: "Caio", date: at(2) }),
    ]);
    expect(comments[0]?.replies.map(({ text }) => text)).toEqual(["Concluído"]);
  });

  it("a que faz par com outra não se repete, e a que responde ao que sumiu não se perde", () => {
    const comments = commentsFrom([
      mark({ id: "raiz" }),
      mark({ id: "par", inReplyTo: "raiz", grouped: true, text: "o mesmo" }),
      mark({ id: "órfã", inReplyTo: "sumiu", text: "Resposta" }),
    ]);
    expect(comments.map(({ id }) => id).sort()).toEqual(["raiz", "órfã"]);
    expect(comments.flatMap(({ replies }) => replies)).toEqual([]);
  });

  it("o parecer cujo original foi apagado não aparece sozinho", () => {
    const verdict = mark({ inReplyTo: "apagada", state: "Accepted", text: "Accepted set by Bia" });
    expect(commentsFrom([verdict])).toEqual([]);
  });

  it("uma corrente enorme de respostas é lida de uma vez, sem refazer o caminho", () => {
    const chain = Array.from({ length: 30_000 }, (_, index) =>
      mark({ id: `${index}`, inReplyTo: index === 0 ? null : `${index - 1}`, text: "ok" }),
    );
    const [root, ...rest] = commentsFrom(chain.reverse());
    expect(root?.id).toBe("0");
    expect(root?.replies).toHaveLength(29_999);
    expect(rest).toEqual([]);

    const ring = chain.map((link) => ({ ...link, inReplyTo: link.inReplyTo ?? "29999" }));
    expect(commentsFrom(ring)).toHaveLength(30_000);
  });

  it("um círculo de respostas não prende a leitura nem some com elas", () => {
    const comments = commentsFrom([
      mark({ id: "a", inReplyTo: "b" }),
      mark({ id: "b", inReplyTo: "a" }),
      mark({ id: "c", inReplyTo: "c" }),
    ]);
    expect(comments.map(({ id }) => id).sort()).toEqual(["a", "b", "c"]);
  });
});

describe("o filtro", () => {
  const [comment] = commentsFrom([
    mark({ id: "raiz", kind: "highlight", text: "Conferir a garantia" }),
    mark({ inReplyTo: "raiz", author: "João", text: "União" }),
  ]);
  const passes = (query: string, quote = "") =>
    comment !== undefined && matches(comment, quote, { ...NO_FILTER, query });

  it("acha sem acento nem caixa em tudo o que a linha mostra", () => {
    for (const query of ["GARANTIA", "joao", "uniao", "realce", ""]) {
      expect(passes(query), query).toBe(true);
    }
    expect(passes("limites")).toBe(false);
    expect(passes("limites", "verificação de limites")).toBe(true);
  });

  it("escolhe por tipo e por autor, com quem respondeu entre os autores", () => {
    if (!comment) throw new Error("sem comentário");
    expect(matches(comment, "", { ...NO_FILTER, kind: "note" })).toBe(false);
    expect(matches(comment, "", { ...NO_FILTER, author: "João" })).toBe(true);
    expect(choicesIn([comment])).toEqual({ kinds: ["highlight"], authors: ["Ana", "João"] });
  });
});

describe("o trecho marcado", () => {
  const line = (str: string, y: number, extra: Partial<TextPiece> = {}): TextPiece => ({
    str,
    transform: [12, 0, 0, 12, 100, y],
    width: str.length * 6,
    height: 12,
    hasEOL: true,
    ...extra,
  });
  /** Um retângulo na forma dos `/QuadPoints`. */
  const quad = (x1: number, y1: number, x2: number, y2: number) => [x1, y2, x2, y2, x1, y1, x2, y1];

  it("são as palavras debaixo da marca, na ordem, de uma linha à outra", () => {
    const words = wordsOf([line("A operação de crédito", 700), line("exige verificação", 680)]);
    // De "crédito" ao fim de "exige".
    const quads = [...quad(100 + 14 * 6, 698, 240, 710), ...quad(100, 678, 131, 690)];
    expect(quoteUnder(words, quads)).toBe("crédito exige");
  });

  it("não separa a palavra que o arquivo parte em dois pedaços", () => {
    const words = wordsOf([
      line("Con", 700, { hasEOL: false }),
      line("trato", 700, { transform: [12, 0, 0, 12, 118, 700] }),
    ]);
    expect(quoteUnder(words, quad(90, 698, 200, 712))).toBe("Contrato");
  });

  it("vale para o texto em pé", () => {
    const words = wordsOf([line("De pé", 100, { transform: [0, 12, -12, 0, 300, 100] })]);
    expect(quoteUnder(words, quad(286, 98, 302, 140))).toBe("De pé");
  });

  it("é cortado quando a marca cobre a página", () => {
    const words = wordsOf([line("palavra ".repeat(500), 700)]);
    const quote = quoteUnder(words, quad(0, 0, 100_000, 800));
    expect(quote.length).toBeLessThanOrEqual(401);
    expect(quote.endsWith("…")).toBe(true);
  });
});
