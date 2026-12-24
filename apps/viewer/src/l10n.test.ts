import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

const FALLBACK = /const text = "pdfjs-[^\n]*/;
const MESSAGE = /pdfjs-[a-z0-9-]*[a-z0-9]/g;

/** Os textos que o código do pdf.js pede, fora o catálogo em inglês embutido nele. */
function usedMessages(): string[] {
  const code = ["build/pdf.mjs", "web/pdf_viewer.mjs"]
    .map((file) => read(`../node_modules/pdfjs-dist/${file}`).replace(FALLBACK, ""))
    .join("\n");
  return [...new Set(code.match(MESSAGE))].sort();
}

describe("textos do pdf.js em português", () => {
  const catalog = read("../public/l10n/pdfjs.pt-BR.ftl");

  it("traduz todos os que o visualizador usa, e só eles", () => {
    const translated = [...catalog.matchAll(/^(pdfjs-[a-z0-9-]+) =/gm)].map(([, id]) => id ?? "");
    expect(translated.sort()).toEqual(usedMessages());
  });

  it("está no endereço que o pdf.js procura", () => {
    const link = /<link[^>]*type="application\/l10n"[^>]*href="([^"]+)"/.exec(
      read("../index.html"),
    );
    const paths = JSON.parse(read(`../public${link?.[1]}`)) as Record<string, string>;
    expect(paths["pt-br"]).toBe("pdfjs.pt-BR.ftl");
  });
});
