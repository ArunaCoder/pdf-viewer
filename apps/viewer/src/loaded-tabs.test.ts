import { describe, expect, it } from "vitest";

import { LoadedTabs, MAX_LOADED } from "./loaded-tabs";

interface Tab {
  name: string;
  holding: boolean;
}

function bench(names: string) {
  const tabs: Tab[] = [...names].map((name) => ({ name, holding: true }));
  const loaded = new LoadedTabs<Tab>(() => tabs);
  const visit = (order: string): void => {
    for (const name of order) {
      const tab = tabs.find((candidate) => candidate.name === name);
      if (tab) loaded.show(tab);
    }
  };
  const surplus = (): string[] => loaded.surplus().map(({ name }) => name);
  return { tabs, loaded, visit, surplus };
}

describe("os documentos carregados", () => {
  it("até o limite, todos ficam", () => {
    const { visit, surplus } = bench("abcde");
    expect(MAX_LOADED).toBe(5);
    visit("abcde");
    expect(surplus()).toEqual([]);
  });

  it("além dele, saem os vistos há mais tempo", () => {
    const { visit, surplus } = bench("abcdefg");
    visit("abcdefgab");
    expect(surplus()).toEqual(["c", "d"]);
  });

  it("os que ninguém viu saem antes", () => {
    const { visit, surplus } = bench("abcdefg");
    visit("dcba");
    expect(surplus()).toEqual(["e", "f"]);
  });

  it("os vistos por último vêm primeiro, e no fim os que ninguém viu, na ordem da faixa", () => {
    const { tabs, loaded, visit } = bench("abcde");
    visit("bcab");
    expect(loaded.recent.map(({ name }) => name).join("")).toBe("bacde");
    expect(tabs.map(({ name }) => name).join(""), "a faixa fica como estava").toBe("abcde");
  });

  it("o que já descansa, ou foi fechado, não conta", () => {
    const { tabs, loaded, visit, surplus } = bench("abcdefg");
    visit("abcdefg");
    for (const tab of tabs.slice(0, 2)) tab.holding = false;
    expect(surplus()).toEqual([]);
    expect(loaded.hasRoom).toBe(false);
    tabs.splice(2, 1);
    expect(loaded.hasRoom).toBe(true);
  });

  it("os que chegam sem ser vistos guardam o lugar do que vai para a frente", () => {
    const { tabs, loaded, visit } = bench("abcd");
    expect(loaded.hasRoom).toBe(false);
    visit("a");
    expect(loaded.hasRoom).toBe(true);
    tabs.push({ name: "e", holding: true });
    expect(loaded.hasRoom).toBe(false);
  });
});
