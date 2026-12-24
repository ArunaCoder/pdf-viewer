import { beforeEach, describe, expect, it, vi } from "vitest";

const rust = vi.hoisted(() => ({ fileOnDisk: vi.fn(), reloadDocument: vi.fn() }));
const ui = vi.hoisted(() => ({ toast: vi.fn(() => () => undefined), hasLayer: () => false }));
vi.mock("./ipc", async (original) => ({ ...(await original<object>()), ...rust }));
vi.mock("./dialogs", () => ({ ask: vi.fn() }));
vi.mock("./ui", () => ui);

import type { DocumentView } from "./document-view";
import { FileReload } from "./file-reload";

const info = { id: 1, name: "a.pdf", size: 9, path: "C:\\a.pdf", parentId: null, view: null };

function tab(revision: number) {
  return {
    info,
    saver: { revision, modified: revision > 0, canSave: revision > 0, saving: false },
    annotator: { finish: () => null },
    fileNotice: { show: vi.fn(), hide: vi.fn() },
    currentReading: () => null,
    continueFrom: () => undefined,
    inherit: () => undefined,
    opened: () => Promise.resolve(null),
  };
}

/** Recarrega a aba com o arquivo fora de alcance na consulta, e de volta, mudado, ao abrir. */
async function reloadAsItReturns(revision: number) {
  const old = tab(revision);
  const swap = vi.fn();
  const discard = vi.fn();
  const reloads = new FileReload({
    active: () => null,
    includes: (view) => view === (old as unknown as DocumentView),
    prepare: () => tab(0) as unknown as DocumentView,
    swap,
    discard,
  });
  await reloads.reload(old as unknown as DocumentView);
  return { old, swap, discard };
}

describe("o arquivo que volta a existir bem na hora de recarregar", () => {
  beforeEach(() => {
    rust.fileOnDisk.mockResolvedValue({ state: "away" });
    rust.reloadDocument.mockResolvedValue({ ...info, id: 2 });
  });

  it("não leva embora o que a pessoa preencheu", async () => {
    const { old, swap, discard } = await reloadAsItReturns(3);
    expect(swap).not.toHaveBeenCalled();
    expect(discard).toHaveBeenCalledOnce();
    expect(old.fileNotice.show).toHaveBeenCalledOnce();
  });

  it("toma o lugar da aba em que ninguém mexeu", async () => {
    const { swap, discard } = await reloadAsItReturns(0);
    expect(swap).toHaveBeenCalledOnce();
    expect(discard).not.toHaveBeenCalled();
  });
});
