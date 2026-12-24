import { describe, expect, it } from "vitest";

import { cleanName, MAX_NAME, withBookmark, withoutBookmark } from "./bookmark-list";

describe("a lista de marcadores", () => {
  const list = [
    { page: 2, name: "Objeto" },
    { page: 9, name: "Assinaturas" },
  ];

  it("fica na ordem das páginas, com um marcador por página", () => {
    expect(withBookmark(list, { page: 4, name: "Garantia" }).map(({ page }) => page)).toEqual([
      2, 4, 9,
    ]);
    expect(withBookmark(list, { page: 2, name: "Do objeto" })).toEqual([
      { page: 2, name: "Do objeto" },
      { page: 9, name: "Assinaturas" },
    ]);
  });

  it("perde só o da página pedida, e a de antes não muda", () => {
    expect(withoutBookmark(list, 2)).toEqual([{ page: 9, name: "Assinaturas" }]);
    expect(withoutBookmark(list, 3)).toEqual(list);
    expect(list).toHaveLength(2);
  });
});

describe("o nome", () => {
  it("vira uma linha só, sem sobras, como o Rust o aceita", () => {
    expect(cleanName("  Cláusula\t3\n garantia ")).toBe("Cláusula 3 garantia");
    expect(cleanName(" \u0007 ")).toBe("");
  });

  it("é cortado no limite sem partir um caractere ao meio", () => {
    const name = cleanName("😀".repeat(MAX_NAME + 5));
    expect([...name]).toHaveLength(MAX_NAME);
    expect(name.endsWith("😀")).toBe(true);
  });
});
