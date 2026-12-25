import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AttachmentSearch, type Outcome } from "./attachment-search";
import { type Attachment, IpcFailure, searchableBytes } from "./ipc";

// No Node, o pdf.js moderno não carrega; o buscador é o mesmo.
vi.mock("./pdfjs", async () => {
  const pdfjsLib = await import("pdfjs-dist/legacy/build/pdf.mjs");
  Object.assign(globalThis, { pdfjsLib });
  return { pdfjsLib, viewerLib: await import("pdfjs-dist/legacy/web/pdf_viewer.mjs") };
});

vi.mock("./ipc", async (original) => ({
  ...(await original<typeof import("./ipc")>()),
  searchableBytes: vi.fn(),
  verifyAttachment: async () => ({ status: "not_declared" }),
}));

const extract = vi.mocked(searchableBytes);

const TERM = {
  query: "limite",
  options: { caseSensitive: false, matchDiacritics: false, entireWord: false },
};

function textFile(id: number): Attachment {
  return {
    id,
    name: `${id}.txt`,
    fileName: `${id}.txt`,
    description: null,
    mimeType: "text/plain",
    declaredSize: null,
    created: null,
    modified: null,
    hasChecksum: false,
    relationship: null,
    origin: { kind: "document" },
    folder: [],
    kind: "text",
    imageType: null,
    open: { verdict: "free" },
  };
}

const FILES = [1, 2, 3].map(textFile);

const bytesOf = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;

/** Os anexos que o Rust está extraindo, à espera de o teste dizer que terminou. */
let pending: Array<{ id: number; finish: (text: string) => void }>;

const said = ({ outcomes }: AttachmentSearch): string[] =>
  [...outcomes.values()].map((outcome: Outcome) => {
    if (outcome.kind === "refused") return outcome.reason;
    return outcome.kind === "searched" ? String(outcome.total) : "waiting";
  });

beforeEach(() => {
  pending = [];
  // O happy-dom não tem o agendador do navegador.
  vi.stubGlobal("scheduler", { postTask: async () => undefined });
  extract.mockReset();
  extract.mockImplementation(
    (_, id) =>
      new Promise((resolve) => {
        pending.push({ id, finish: (text) => resolve(bytesOf(text)) });
      }),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const reading = async (id: number) => {
  await vi.waitFor(() => expect(pending.at(-1)?.id).toBe(id));
  return pending.at(-1)?.finish ?? (() => undefined);
};

describe("a busca nos anexos", () => {
  it("extrai um de cada vez, e a busca seguinte aproveita o que está em curso", async () => {
    const search = new AttachmentSearch(1, () => undefined);
    search.start(FILES, TERM);
    const first = await reading(1);
    search.start(FILES, { ...TERM, query: "outro" });
    search.start(FILES, { ...TERM, query: "global" });
    first("limite global");
    const second = await reading(2);
    expect(
      pending.map(({ id }) => id),
      "um por vez, nenhum repetido",
    ).toEqual([1, 2]);
    second("nada");
    (await reading(3))("global e global");
    await vi.waitFor(() => expect(search.running).toBe(false));
    expect(said(search)).toEqual(["1", "0", "2"]);
  });

  it("nada da busca abandonada chega depois dela", async () => {
    const changed = vi.fn();
    const search = new AttachmentSearch(1, changed);
    search.start(FILES, TERM);
    const first = await reading(1);
    search.clear();
    changed.mockClear();
    first("limite");
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(changed).not.toHaveBeenCalled();
    expect(search.outcomes.size).toBe(0);
    expect(pending, "e os outros nem são extraídos").toHaveLength(1);
  });

  it("a falha de um diz o motivo e não para os outros", async () => {
    extract.mockImplementation(async (_, id) => {
      if (id === 1) throw new IpcFailure("attachment_too_large", "simulated");
      if (id === 2) throw new IpcFailure("attachment_undecodable", "simulated");
      return bytesOf("limite");
    });
    const search = new AttachmentSearch(1, () => undefined);
    search.start(FILES, TERM);
    await vi.waitFor(() => expect(search.running).toBe(false));
    expect(said(search)).toEqual(["too_large", "damaged", "1"]);
    expect(search.resumable, "tentar de novo daria no mesmo").toBe(0);
  });

  it("passado o tempo da busca inteira, o que falta fica como não buscado", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const search = new AttachmentSearch(1, () => undefined);
    const many = Array.from({ length: 8 }, (_, index) => textFile(index + 1));
    search.start(many, TERM);
    await vi.advanceTimersByTimeAsync(0);
    pending.at(-1)?.finish("limite");
    // Cada um dos seguintes gasta os dois minutos dele, até acabarem os dez da busca.
    for (let minute = 0; minute < 11; minute += 1) await vi.advanceTimersByTimeAsync(60_000);
    vi.useRealTimers();
    await vi.waitFor(() => expect(search.running).toBe(false));
    expect(said(search)).toEqual(["1", ...Array.from({ length: 7 }, () => "time")]);
    expect(pending.length, "os últimos não chegaram a ser extraídos").toBeLessThan(8);
    expect(search.resumable).toBe(7);
  });
});
