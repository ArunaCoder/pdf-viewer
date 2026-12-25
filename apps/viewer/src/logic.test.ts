import { describe, expect, it } from "vitest";

import { errorMessage, IpcFailure, toFailure } from "./ipc";
import { comboOf } from "./shortcuts";
import { cycleIndex, indexAfterClose, insertionIndex, moveItem, restoredOrder } from "./tab-order";
import { decodeText } from "./text-encoding";

describe("ordem das abas", () => {
  it("ativa a da direita ao fechar, ou a da esquerda quando era a última", () => {
    expect(indexAfterClose(1, 4)).toBe(1);
    expect(indexAfterClose(3, 4)).toBe(2);
    expect(indexAfterClose(0, 1)).toBeNull();
  });

  it("dá a volta nas pontas com Ctrl+Tab", () => {
    expect(cycleIndex(2, 3, 1)).toBe(0);
    expect(cycleIndex(0, 3, -1)).toBe(2);
    expect(cycleIndex(0, 0, 1)).toBe(0);
  });

  it("muda uma aba de lugar, e para nas pontas", () => {
    const moved = (from: number, to: number) => {
      const tabs = ["a", "b", "c"];
      moveItem(tabs, from, to);
      return tabs.join("");
    };
    expect(moved(0, 1)).toBe("bac");
    expect(moved(0, 2)).toBe("bca");
    expect(moved(2, 0)).toBe("cab");
    expect(moved(0, -1)).toBe("abc");
    expect(moved(1, 9)).toBe("acb");
  });

  const file = (id: number) => ({ id, parentId: null });
  const attachment = (id: number, parentId: number) => ({ id, parentId });

  it("põe o anexo aberto ao lado do documento de onde ele saiu", () => {
    const tabs = [file(1), file(2), file(3)];
    expect(insertionIndex(attachment(4, 2), tabs)).toBe(2);
    expect(insertionIndex(attachment(4, 9), tabs)).toBe(3);
  });

  it("põe o arquivo na ordem em que foi pedido, mesmo que abra por último", () => {
    expect(insertionIndex(file(2), [file(1), attachment(5, 1), file(3)])).toBe(2);
    expect(insertionIndex(file(6), [file(1), attachment(5, 1), file(3)])).toBe(3);
    expect(insertionIndex(file(1), [file(2)])).toBe(0);
  });

  it("devolve as abas de antes da recarga, com o que abriu no meio dela", () => {
    const documents = [file(1), file(2), attachment(3, 1), file(4)];
    const ids = (order: number[]) =>
      restoredOrder(documents, { order, active: null }).map((info) => info.id);
    expect(ids([2, 1, 3])).toEqual([2, 1, 3, 4]);
    expect(ids([])).toEqual([1, 3, 2, 4]);
    expect(ids([7, 4, 3, 2, 1])).toEqual([4, 3, 2, 1]);
  });
});

describe("comboOf", () => {
  const key = (
    k: string,
    mods: Partial<Record<"ctrlKey" | "metaKey" | "shiftKey" | "altKey", boolean>> = {},
  ) => ({
    key: k,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    ...mods,
  });

  it("normaliza modificadores em ordem fixa e a tecla em minúsculas", () => {
    expect(comboOf(key("A", { ctrlKey: true, shiftKey: true }))).toBe("ctrl+shift+a");
    expect(comboOf(key("F11"))).toBe("f11");
    expect(comboOf(key(" "))).toBe("space");
    expect(comboOf(key("o", { metaKey: true }))).toBe("ctrl+o");
  });

  it("o ponto de interrogação vale pelo sinal, com Shift ou com AltGr", () => {
    expect(comboOf(key("?", { shiftKey: true }))).toBe("?");
    expect(comboOf(key("?", { ctrlKey: true, altKey: true }))).toBe("?");
    expect(comboOf(key("?", { ctrlKey: true, shiftKey: true }))).toBe("ctrl+shift+?");
  });
});

describe("erros do IPC", () => {
  it("reconhece o erro na forma do contrato", () => {
    const failure = toFailure({
      code: "wrong_password",
      message: "the password does not open the PDF",
    });
    expect(failure).toBeInstanceOf(IpcFailure);
    expect(failure.code).toBe("wrong_password");
    expect(failure.message).toBe(errorMessage("wrong_password"));
    expect(failure.detail).toBe("the password does not open the PDF");
  });

  it("trata o que não vem na forma do contrato como interno", () => {
    expect(toFailure("boom").code).toBe("internal");
    expect(toFailure({ code: 3 }).code).toBe("internal");
  });
});

describe("decodeText", () => {
  const bytes = (values: number[]): ArrayBuffer => new Uint8Array(values).buffer;

  it("lê UTF-8 e cai para Windows-1252 quando não é UTF-8", () => {
    const utf8 = new TextEncoder().encode("ação").buffer as ArrayBuffer;
    expect(decodeText(utf8)).toEqual({ text: "ação", encoding: "utf-8" });
    // "ação" em Windows-1252: ç = 0xE7, ã = 0xE3.
    const legacy = bytes([0x61, 0xe7, 0xe3, 0x6f]);
    expect(decodeText(legacy)).toEqual({ text: "ação", encoding: "windows-1252" });
  });

  it("respeita o BOM de UTF-16", () => {
    expect(decodeText(bytes([0xff, 0xfe, 0x61, 0x00])).text).toBe("a");
    expect(decodeText(bytes([0xfe, 0xff, 0x00, 0x61])).text).toBe("a");
  });
});
