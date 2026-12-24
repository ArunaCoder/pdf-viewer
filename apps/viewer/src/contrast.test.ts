import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// O contraste dos tokens, medido pela conta da WCAG: 4,5:1 em texto, 3:1 no contorno de um
// controle e no anel de foco. Um token novo de cor entra aqui com o par em que ele é usado.

type Rgba = [red: number, green: number, blue: number, alpha: number];

const css = readFileSync("src/styles/tokens.css", "utf8");

/** As variáveis declaradas nos blocos do seletor, na ordem do arquivo. */
function variables(selector: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const [, selectors, body] of css.matchAll(/(^:root[^{]*)\{([^}]*)\}/gm)) {
    if (!selectors?.split(",").some((one) => one.trim() === selector)) continue;
    for (const [, name, value] of (body ?? "").matchAll(/(--[\w-]+):\s*([^;]+);/g)) {
      if (name && value) found[name] = value.trim();
    }
  }
  return found;
}

const THEMES = {
  escuro: { ...variables(":root"), ...variables(':root[data-theme="dark"]') },
  claro: { ...variables(":root"), ...variables(':root[data-theme="light"]') },
};

function colorsIn(theme: Record<string, string>, value: string): Rgba[] {
  const resolved = value.replace(/var\((--[\w-]+)\)/g, (_, name: string) => theme[name] ?? "");
  return [...resolved.matchAll(/#([0-9a-f]{6})\b|rgb\((\d+) (\d+) (\d+)(?: \/ ([\d.]+))?\)/gi)].map(
    ([, hex, red, green, blue, alpha]) =>
      hex
        ? [
            Number.parseInt(hex.slice(0, 2), 16),
            Number.parseInt(hex.slice(2, 4), 16),
            Number.parseInt(hex.slice(4, 6), 16),
            1,
          ]
        : [Number(red), Number(green), Number(blue), alpha === undefined ? 1 : Number(alpha)],
  );
}

/** As cores do token: uma, ou cada parada do degradê. */
function token(theme: Record<string, string>, name: string): Rgba[] {
  const colors = colorsIn(theme, theme[name] ?? "");
  expect(colors, `${name} tem cor`).not.toEqual([]);
  return colors;
}

function over([red, green, blue, alpha]: Rgba, [r, g, b]: Rgba): Rgba {
  const mix = (top: number, bottom: number): number => top * alpha + bottom * (1 - alpha);
  return [mix(red, r), mix(green, g), mix(blue, b), 1];
}

function luminance([red, green, blue]: Rgba): number {
  const linear = (channel: number): number => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
}

function ratio(a: Rgba, b: Rgba): number {
  const [low = 0, high = 0] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}

const SURFACES = ["--bg-deep", "--bg", "--surface-1", "--surface-2", "--surface-3"];

const TEXT = [
  "--text-1",
  "--text-2",
  "--text-3",
  "--accent-text",
  "--danger",
  "--warning",
  "--success",
];

describe.each(Object.entries(THEMES))("contraste no tema %s", (_, theme) => {
  const worst = (front: string, back: string, under?: string): number => {
    const base = under ? token(theme, under) : [[0, 0, 0, 1] satisfies Rgba];
    const backs = token(theme, back).flatMap((color) => base.map((below) => over(color, below)));
    return Math.min(
      ...token(theme, front).flatMap((color) => backs.map((below) => ratio(color, below))),
    );
  };

  it.each(TEXT)("%s se lê em toda superfície", (name) => {
    for (const surface of SURFACES) {
      expect(worst(name, surface), `${name} em ${surface}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("os avisos se leem sobre o fundo da própria cor", () => {
    for (const name of ["danger", "warning", "success"]) {
      for (const surface of ["--surface-1", "--surface-2"]) {
        expect(worst(`--${name}`, `--${name}-soft`, surface), name).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("o texto dos botões e do selo se lê em cada ponto do degradê", () => {
    expect(worst("--text-on-accent", "--gradient-brand")).toBeGreaterThanOrEqual(4.5);
    expect(worst("--text-on-accent", "--badge")).toBeGreaterThanOrEqual(4.5);
    expect(worst("--accent-text", "--accent-soft", "--surface-1")).toBeGreaterThanOrEqual(4.5);
    expect(worst("--surface-1", "--danger")).toBeGreaterThanOrEqual(4.5);
  });

  it("a marca se lê na barra e na tela inicial", () => {
    expect(worst("--gradient-text", "--bg-deep")).toBeGreaterThanOrEqual(4.5);
  });

  it("o anel de foco e a borda dos campos se veem em toda superfície", () => {
    for (const name of ["--accent-ring", "--control-border"]) {
      for (const surface of SURFACES) {
        expect(worst(name, surface), `${name} em ${surface}`).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it("o texto se lê sobre o destaque da busca, na prévia e no papel", () => {
    for (const name of ["--match", "--match-current"]) {
      expect(worst("--text-1", name, "--bg-deep"), name).toBeGreaterThanOrEqual(4.5);
      expect(worst("--paper-text", name, "--paper"), name).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("a marca da ocorrência atual se vê, na prévia e no papel", () => {
    for (const surface of ["--bg-deep", "--paper"]) {
      expect(worst("--match-ring", surface), surface).toBeGreaterThanOrEqual(3);
    }
  });

  it("os ícones por tipo de anexo se veem no cartão", () => {
    for (const name of ["--kind-pdf", "--kind-image", "--kind-text"]) {
      expect(worst(name, "--surface-3"), name).toBeGreaterThanOrEqual(3);
    }
  });
});
