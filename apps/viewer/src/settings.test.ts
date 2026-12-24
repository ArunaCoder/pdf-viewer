import { describe, expect, it } from "vitest";

import { merged } from "./settings";
import { DEFAULT_SETTINGS } from "./settings-defaults.generated";

describe("preferências", () => {
  it("a mudança troca só o que diz, no grupo dela", () => {
    const changed = merged(DEFAULT_SETTINGS, { reading: { zoom: "page-width" } });
    expect(changed.reading).toEqual({ ...DEFAULT_SETTINGS.reading, zoom: "page-width" });
    expect(changed.appearance).toEqual(DEFAULT_SETTINGS.appearance);
    expect(changed.attachments).toEqual(DEFAULT_SETTINGS.attachments);
  });
});
