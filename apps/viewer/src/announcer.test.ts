import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { announce, mountAnnouncer } from "./announcer";

const region = () => document.querySelector("[role=status]")?.textContent;

describe("o que se diz ao leitor de tela", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mountAnnouncer();
  });

  afterEach(() => {
    vi.runAllTimers();
    vi.useRealTimers();
  });

  it("de várias seguidas, diz só a última, com o que vale na hora", () => {
    let page = 1;
    for (page = 2; page < 6; page += 1) {
      announce(() => `Página ${page}`);
      vi.advanceTimersByTime(100);
    }
    expect(region()).toBe("");
    vi.advanceTimersByTime(300);
    expect(region()).toBe("Página 6");
  });

  it("a mesma frase, pedida de novo, entra de novo na região", () => {
    announce(() => "Página 3");
    vi.advanceTimersByTime(400);
    announce(() => "Página 3");
    expect(region()).toBe("");
    vi.advanceTimersByTime(400);
    expect(region()).toBe("Página 3");
  });

  it("dita, a frase sai", () => {
    announce(() => "Página 3");
    vi.advanceTimersByTime(400 + 4000);
    expect(region()).toBe("");
  });
});
