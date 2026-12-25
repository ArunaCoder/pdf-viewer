import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Cor, raio, sombra, duração e corpo de letra saem de `tokens.css`: aqui fica o que o componente
// escreveria por conta própria. O zero é neutro, e a máscara de um degradê não é cor de tela.

const LOOSE: Record<string, RegExp> = {
  cor: /#[\da-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|color-mix)\(/i,
  raio: /radius:[^;]*\d(?:px|%)/,
  duração: /\b(?!0m?s)[\d.]+m?s\b/,
  letra: /font-size:\s*[\d.]+(?:px|em)/,
};

const folder = "src/styles";
const files = readdirSync(folder).filter((name) => name !== "tokens.css");

/** As linhas de `file` com um valor desses, sem os comentários. */
function looseIn(file: string, value: RegExp): string[] {
  const css = readFileSync(`${folder}/${file}`, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const lines = css.split("\n").map((line) => line.trim());
  return lines.filter((line) => value.test(line)).map((line) => `${file}: ${line}`);
}

describe("os estilos dos componentes", () => {
  it.each(Object.entries(LOOSE))("não inventam %s", (_, value) => {
    expect(files.flatMap((file) => looseIn(file, value))).toEqual([]);
  });

  it("não têm letra abaixo de 11 px", () => {
    const tokens = readFileSync(`${folder}/tokens.css`, "utf8");
    const sizes = [...tokens.matchAll(/--text-(?:xs|sm|md|lg|xl|2xl): ([\d.]+)px/g)];
    expect(sizes).toHaveLength(6);
    expect(Math.min(...sizes.map(([, size]) => Number(size)))).toBeGreaterThanOrEqual(11);
  });
});
