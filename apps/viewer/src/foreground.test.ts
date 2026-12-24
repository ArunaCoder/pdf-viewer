import { describe, expect, it } from "vitest";

import { Foreground } from "./foreground";

describe("a aba à vista", () => {
  it("quem espera segue quando ela chega, e sabe quando sai", async () => {
    const foreground = new Foreground();
    let leaving: AbortSignal | null = null;
    const waiting = foreground.arrival().then((signal) => {
      leaving = signal;
    });
    await Promise.resolve();
    expect(leaving).toBeNull();

    foreground.set(true);
    await waiting;
    expect(leaving).toHaveProperty("aborted", false);
    foreground.set(true);
    expect(leaving).toHaveProperty("aborted", false);
    foreground.set(false);
    expect(leaving).toHaveProperty("aborted", true);
  });

  it("cada volta é uma visita nova", async () => {
    const foreground = new Foreground();
    foreground.set(true);
    const first = await foreground.arrival();
    foreground.set(false);
    foreground.set(true);
    const second = await foreground.arrival();
    expect(first.aborted).toBe(true);
    expect(second.aborted).toBe(false);
  });
});
