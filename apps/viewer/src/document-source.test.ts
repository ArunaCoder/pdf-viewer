import { beforeEach, describe, expect, it, vi } from "vitest";

import { openSource, wholeDocument } from "./document-source";

const MIB = 1024 * 1024;
const CHUNK = 64 * 1024;
const RANGED = { size: 40 * MIB + 5, maxRange: 8 * MIB };

const rust = vi.hoisted(() => ({ documentBytes: vi.fn(), documentRange: vi.fn() }));
vi.mock("./ipc", () => rust);

/** O que o pdf.js recebeu: onde começa cada faixa, e o tamanho dela. */
const delivered: Array<[begin: number, length: number]> = [];
vi.mock("./pdfjs", () => ({
  pdfjsLib: {
    PDFDataRangeTransport: class {
      onDataRange(begin: number, bytes: Uint8Array): void {
        delivered.push([begin, bytes.length]);
      }
    },
  },
}));

const settled = () => new Promise((resolve) => setTimeout(resolve));

async function reader() {
  const source = await openSource(7);
  const { range } = source.parameters;
  if (!range) throw new Error("the document is not read in ranges");
  return { source, range };
}

beforeEach(() => {
  delivered.length = 0;
  rust.documentBytes.mockReset().mockResolvedValue(RANGED);
  rust.documentRange
    .mockReset()
    .mockImplementation((_id: number, begin: number, end: number) =>
      Promise.resolve(new ArrayBuffer(end - begin)),
    );
});

describe("o documento que vem inteiro", () => {
  it("vai ao pdf.js de uma vez, sem pedir faixa nenhuma", async () => {
    rust.documentBytes.mockResolvedValue(new Uint8Array([1, 2, 3]).buffer);
    const { size, parameters } = await openSource(7);
    expect(size).toBe(3);
    expect(parameters).toEqual({ data: new Uint8Array([1, 2, 3]) });
    expect(await wholeDocument(7)).toEqual(new Uint8Array([1, 2, 3]));
    expect(rust.documentRange).not.toHaveBeenCalled();
  });
});

describe("o documento que se lê por faixas", () => {
  it("entrega a faixa pedida, e nada adiantado", async () => {
    const { source, range } = await reader();
    expect(source.size).toBe(RANGED.size);
    expect(source.parameters).toMatchObject({ disableAutoFetch: true, disableStream: true });
    range.requestDataRange(3 * CHUNK, 5 * CHUNK);
    await settled();
    expect(rust.documentRange.mock.calls).toEqual([[7, 3 * CHUNK, 5 * CHUNK]]);
    expect(delivered).toEqual([[3 * CHUNK, 2 * CHUNK]]);
  });

  it("lê cada vez mais quando se procura adiante, pedaço por pedaço", async () => {
    const { range } = await reader();
    let at = 0;
    while (at < RANGED.size) {
      range.requestDataRange(at, Math.min(at + CHUNK, RANGED.size));
      await vi.waitFor(() => expect(delivered.at(-1)?.[0]).toBe(at));
      at += delivered.at(-1)?.[1] ?? 0;
    }
    expect(at).toBe(RANGED.size);
    const lengths = delivered.map(([, length]) => length / CHUNK);
    expect(lengths.slice(0, -1)).toEqual([1, 2, 4, 8, 16, 32, 64, 128, 256]);

    range.requestDataRange(30 * MIB, 30 * MIB + CHUNK);
    await settled();
    expect(delivered.at(-1), "noutro lugar, a procura começa curta").toEqual([30 * MIB, CHUNK]);
  });

  it("a faixa que já diz o tamanho vem como foi pedida, e a que segue dela, curta", async () => {
    const { range } = await reader();
    range.requestDataRange(0, 3 * MIB);
    range.requestDataRange(3 * MIB, 5 * MIB);
    range.requestDataRange(5 * MIB, 5 * MIB + CHUNK);
    await settled();
    expect(delivered.map(([, length]) => length)).toEqual([3 * MIB, 2 * MIB, CHUNK]);
  });

  it("uma procura no meio de outra não a faz recomeçar curta", async () => {
    const { range } = await reader();
    for (const [first, second] of [
      [0, 20 * MIB],
      [CHUNK, 21 * MIB],
      [3 * CHUNK, 22 * MIB],
    ] as const) {
      range.requestDataRange(first, first + CHUNK);
      range.requestDataRange(second, second + CHUNK);
    }
    await settled();
    expect(delivered.map(([, length]) => length / CHUNK)).toEqual([1, 1, 2, 1, 4, 1]);
  });

  it("não passa do fim do documento", async () => {
    const { range } = await reader();
    range.requestDataRange(40 * MIB - CHUNK, 40 * MIB);
    range.requestDataRange(40 * MIB, RANGED.size);
    await settled();
    expect(delivered.at(-1)).toEqual([40 * MIB, 5]);
  });

  it("monta em pedaços a faixa maior que o máximo, e a entrega de uma vez", async () => {
    const { range } = await reader();
    range.requestDataRange(0, 20 * MIB);
    await vi.waitFor(() => expect(delivered).toEqual([[0, 20 * MIB]]));
    expect(rust.documentRange.mock.calls).toEqual([
      [7, 0, 8 * MIB],
      [7, 8 * MIB, 16 * MIB],
      [7, 16 * MIB, 20 * MIB],
    ]);
  });

  it("junta o documento inteiro, cada pedaço no lugar", async () => {
    const bytes = Uint8Array.from({ length: 11 }, (_, index) => index);
    rust.documentBytes.mockResolvedValue({ size: 11, maxRange: 4 });
    rust.documentRange.mockImplementation((_id: number, begin: number, end: number) =>
      Promise.resolve(bytes.slice(begin, end).buffer),
    );
    expect(await wholeDocument(7)).toEqual(bytes);
    expect(rust.documentRange).toHaveBeenCalledTimes(3);
  });

  it("a faixa que chega depois de o documento fechar não vai a ninguém", async () => {
    const { range } = await reader();
    range.requestDataRange(0, 20 * MIB);
    range.abort();
    await settled();
    expect(delivered).toEqual([]);
    expect(rust.documentRange, "nem se pede o resto dela").toHaveBeenCalledTimes(1);
  });

  it("a faixa que não vem faz falhar quem espera o documento, com o motivo", async () => {
    const { source, range } = await reader();
    const reason = new Error("unknown_document");
    rust.documentRange.mockRejectedValue(reason);
    range.requestDataRange(0, CHUNK);
    await expect(source.lost).rejects.toBe(reason);
    expect(delivered).toEqual([]);
  });
});
