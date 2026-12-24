import { readdirSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { COMMENT_ICONS, commentIcon, withLocalZone } from "./annotation-data";

const IMAGES = "../node_modules/pdfjs-dist/web/images";

describe("ícone do comentário", () => {
  it("é um dos que o pdf.js traz", () => {
    const images = readdirSync(new URL(IMAGES, import.meta.url));
    expect(images).toEqual(
      expect.arrayContaining(COMMENT_ICONS.map((name) => `annotation-${name.toLowerCase()}.svg`)),
    );
  });

  it("conserva os nomes do formato e troca os outros pela nota", () => {
    expect(commentIcon("Help")).toBe("Help");
    expect(commentIcon("NoIcon")).toBe("NoIcon");
    expect(commentIcon("Checkmark")).toBe("Check");
    for (const name of ["Star", "CrossHairs", "RightArrow", "../note", ""]) {
      expect(commentIcon(name)).toBe("Note");
    }
  });
});

describe("data sem fuso", () => {
  /** O instante que o pdf.js entende de uma data com fuso. */
  const instant = (date: string): Date => {
    const [, digits = "", sign, hours = "", minutes = ""] =
      /^D:(\d{14})([+-])(\d\d)'(\d\d)'$/.exec(date) ?? [];
    const iso = digits.replace(/(....)(..)(..)(..)(..)(..)/, "$1-$2-$3T$4:$5:$6");
    return new Date(`${iso}${sign}${hours}:${minutes}`);
  };

  it("vale na hora deste computador, seja qual for o fuso dele", () => {
    expect(instant(withLocalZone("D:20260302143000"))).toEqual(new Date(2026, 2, 2, 14, 30));
    expect(instant(withLocalZone("D:20260302"))).toEqual(new Date(2026, 2, 2));
    expect(instant(withLocalZone("D:2026"))).toEqual(new Date(2026, 0, 1));
  });

  it("com fuso, ou fora do formato, fica como está", () => {
    for (const raw of ["D:20260302143000-03'00'", "D:20260302143000Z", "ontem", ""]) {
      expect(withLocalZone(raw)).toBe(raw);
    }
  });
});
