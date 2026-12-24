import { describe, expect, it } from "vitest";

import { openingLabel } from "./opening-notice";
import { stateText } from "./recents";

describe("avisos da chegada de documentos", () => {
  it("nomeia o arquivo que está abrindo e conta os outros", () => {
    expect(openingLabel(["a.pdf"])).toBe("Abrindo a.pdf…");
    expect(openingLabel(["a.pdf", "b.pdf", "c.pdf"])).toBe("Abrindo a.pdf e mais 2…");
  });

  it("só o recente que não está à mão tem motivo", () => {
    expect(stateText("available")).toBeNull();
    expect(stateText("missing")).not.toBe(stateText("unreachable"));
  });
});
