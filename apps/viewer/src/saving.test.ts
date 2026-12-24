import { beforeEach, describe, expect, it, vi } from "vitest";

import { type DocumentInfo, IpcFailure, type SavedFile } from "./ipc";
import { DocumentSaver, type EditablePdf, type SignedState, WindowCloser } from "./saving";

const rust = vi.hoisted(() => ({
  saveDocument: vi.fn(),
  saveEditedCopy: vi.fn(),
  saveDocumentCopy: vi.fn(),
  setUnsaved: vi.fn(),
  acknowledgeClose: vi.fn(),
  closeWindow: vi.fn(),
}));
const ask = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => vi.fn());

vi.mock("./ipc", async (original) => ({ ...(await original<object>()), ...rust }));
vi.mock("./dialogs", () => ({ ask }));
vi.mock("./ui", () => ({ toast, withProgress: (_: string, work: unknown) => work }));

/** Imita o `annotationStorage`: avisa só da primeira alteração desde a última limpeza. */
class FakePdf implements EditablePdf {
  private modified = false;
  private values = new Map<string, string>();
  generating: Promise<void> = Promise.resolve();
  readonly annotationStorage: EditablePdf["annotationStorage"] & {
    onSetModified?: () => void;
    onResetModified?: () => void;
  };

  constructor() {
    this.annotationStorage = { resetModified: () => this.reset() };
  }

  get size(): number {
    return this.values.size;
  }

  fill(field: string, value: string): void {
    this.values.set(field, value);
    if (this.modified) return;
    this.modified = true;
    this.annotationStorage.onSetModified?.();
  }

  undoAll(): void {
    this.values.clear();
    this.reset();
  }

  async saveDocument(): Promise<Uint8Array> {
    const content = [...this.values.values()].join();
    await this.generating;
    this.reset();
    return new TextEncoder().encode(content);
  }

  private reset(): void {
    if (!this.modified) return;
    this.modified = false;
    this.annotationStorage.onResetModified?.();
  }
}

function setup(path: string | null = "C:\\Documentos\\a.pdf", signed: SignedState = "unsigned") {
  const info: DocumentInfo = { id: 7, name: "a.pdf", size: 10, path, parentId: null };
  const pdf = new FakePdf();
  const host = {
    changed: vi.fn(),
    written: vi.fn(),
    signed: () => Promise.resolve(signed),
    finishEditing: vi.fn((): Promise<void> | null => null),
    untouched: () => pdf.size === 0,
  };
  const saver = new DocumentSaver(info, host);
  saver.attach(pdf);
  return { info, host, saver, pdf };
}

const text = (bytes: unknown): string => new TextDecoder().decode(bytes as Uint8Array);
const saved: SavedFile = { path: "D:\\copia.pdf" };

beforeEach(() => {
  vi.resetAllMocks();
  for (const command of Object.values(rust)) command.mockResolvedValue(undefined);
  rust.saveDocument.mockResolvedValue({ path: "C:\\Documentos\\a.pdf" });
  rust.saveEditedCopy.mockResolvedValue(saved);
  rust.saveDocumentCopy.mockResolvedValue(saved);
});

describe("o que está por salvar", () => {
  it("avisa o Rust e a interface só quando muda", async () => {
    const { saver, pdf, host } = setup();
    expect(saver.modified).toBe(false);
    pdf.fill("nome", "Ana");
    saver.touch();
    expect(saver.modified).toBe(true);
    expect(host.changed).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(rust.setUnsaved.mock.calls).toEqual([[7, true]]));
  });

  it("um aviso ao Rust espera o anterior, e o último diz como as coisas ficaram", async () => {
    const { pdf } = setup();
    let answer = (): void => undefined;
    rust.setUnsaved.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        answer = resolve;
      }),
    );
    pdf.fill("nome", "Ana");
    await vi.waitFor(() => expect(rust.setUnsaved).toHaveBeenCalledTimes(1));
    pdf.undoAll();
    await Promise.resolve();
    expect(rust.setUnsaved).toHaveBeenCalledTimes(1);
    answer();
    await vi.waitFor(() => expect(rust.setUnsaved.mock.lastCall).toEqual([7, false]));
  });

  it("desfeito o que havia, o documento volta a estar intacto", () => {
    const { saver, pdf } = setup();
    pdf.fill("nome", "Ana");
    pdf.undoAll();
    expect(saver.modified).toBe(false);
    expect(saver.canSave).toBe(false);
  });

  it("o que se digita enquanto o arquivo é gerado continua por salvar", async () => {
    const { saver, pdf } = setup();
    let finish = (): void => undefined;
    pdf.generating = new Promise((resolve) => {
      finish = resolve;
    });
    pdf.fill("nome", "Ana");
    const saving = saver.save();
    await vi.waitFor(() => expect(saver.saving).toBe(true));
    await Promise.resolve();
    pdf.fill("cidade", "Recife");
    finish();
    expect(await saving).toBe("saved");
    expect(text(rust.saveDocument.mock.lastCall?.[1])).toBe("Ana");
    expect(saver.modified).toBe(true);

    expect(await saver.save()).toBe("saved");
    expect(text(rust.saveDocument.mock.lastCall?.[1])).toBe("Ana,Recife");
    expect(saver.modified).toBe(false);
  });

  it("falhar em gerar o arquivo não perde nem esconde a alteração", async () => {
    const { saver, pdf } = setup();
    pdf.fill("nome", "Ana");
    pdf.saveDocument = () => Promise.reject(new Error("worker"));
    expect(await saver.save()).toBe("failed");
    expect(toast).toHaveBeenCalledWith("error", expect.stringContaining("gerar o arquivo"));
    expect(saver.modified).toBe(true);
    expect(rust.saveDocument).not.toHaveBeenCalled();
  });
});

describe("salvar", () => {
  it("grava no original e atualiza o tamanho do documento", async () => {
    const { saver, pdf, info, host } = setup();
    pdf.fill("nome", "Ana Lima");
    expect(await saver.save()).toBe("saved");
    expect(rust.saveDocument).toHaveBeenCalledWith(7, expect.any(Uint8Array));
    expect(info.size).toBe(8);
    expect(host.written).toHaveBeenCalledTimes(1);
    expect(saver.canSave).toBe(false);
  });

  it("apertar de novo durante a gravação não grava duas vezes", async () => {
    const { saver, pdf } = setup();
    pdf.fill("nome", "Ana");
    await Promise.all([saver.save(), saver.save()]);
    expect(rust.saveDocument).toHaveBeenCalledTimes(1);
  });

  it("a cópia deixa o trabalho a salvo, mas o original continua sem ele", async () => {
    const { saver, pdf } = setup();
    pdf.fill("nome", "Ana");
    expect(await saver.saveCopy()).toBe("saved");
    expect(saver.modified).toBe(false);
    expect(saver.canSave).toBe(true);
    await saver.save();
    expect(rust.saveDocument).toHaveBeenCalledTimes(1);
  });

  it("a cópia por cima do próprio arquivo é uma gravação no original", async () => {
    const { saver, pdf, info, host } = setup();
    rust.saveEditedCopy.mockResolvedValue({ path: info.path });
    pdf.fill("nome", "Ana");
    await saver.saveCopy();
    expect(saver.canSave).toBe(false);
    expect(host.written).toHaveBeenCalledTimes(1);
  });

  it("depois de gravado, a cópia leva o arquivo novo, e não o que foi aberto", async () => {
    const { saver, pdf } = setup();
    pdf.fill("nome", "Ana");
    await saver.save();
    await saver.saveCopy();
    expect(text(rust.saveEditedCopy.mock.lastCall?.[1])).toBe("Ana");
    expect(rust.saveDocumentCopy).not.toHaveBeenCalled();
  });

  it("duas cópias pedidas durante uma gravação vão uma de cada vez", async () => {
    const { saver, pdf } = setup();
    let open = 0;
    rust.saveEditedCopy.mockImplementation(async () => {
      open += 1;
      expect(open).toBe(1);
      await Promise.resolve();
      open -= 1;
      return saved;
    });
    pdf.fill("nome", "Ana");
    const outcomes = await Promise.all([saver.save(), saver.saveCopy(), saver.saveCopy()]);
    expect(outcomes).toEqual(["saved", "saved", "saved"]);
    expect(rust.saveEditedCopy).toHaveBeenCalledTimes(2);
  });

  it("só oferece a cópia quando ela resolve o problema", async () => {
    const { saver, pdf } = setup();
    pdf.fill("nome", "Ana");
    rust.saveDocument.mockRejectedValue(new IpcFailure("edit_mismatch", ""));
    expect(await saver.save()).toBe("failed");
    expect(ask).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith("error", expect.stringContaining("nada foi gravado"));

    rust.saveDocument.mockRejectedValue(new IpcFailure("file_changed", ""));
    ask.mockResolvedValue("copy");
    expect(await saver.save()).toBe("saved");
    expect(rust.saveEditedCopy).toHaveBeenCalledTimes(1);
    expect(saver.modified).toBe(false);
  });
});

describe("documento assinado", () => {
  it.each(["signed", "unknown"] as const)(
    "pergunta antes de gravar no original (%s)",
    async (signed) => {
      const { saver, pdf } = setup(undefined, signed);
      pdf.fill("nome", "Ana");
      ask.mockResolvedValueOnce(null);
      expect(await saver.save()).toBe("cancelled");
      ask.mockResolvedValueOnce("copy");
      expect(await saver.save()).toBe("saved");
      expect(rust.saveDocument).not.toHaveBeenCalled();
      ask.mockResolvedValueOnce("original");
      expect(await saver.save()).toBe("saved");
      pdf.fill("nome", "Ana Lima");
      expect(await saver.save(), "a escolha vale para as próximas").toBe("saved");
      expect(ask).toHaveBeenCalledTimes(3);
      expect(rust.saveDocument).toHaveBeenCalledTimes(2);
    },
  );
});

describe("fechar", () => {
  it("espera a gravação em curso em vez de perguntar", async () => {
    const { saver, pdf } = setup();
    pdf.fill("nome", "Ana");
    const saving = saver.save();
    expect(await saver.confirmClose()).toBe(true);
    await saving;
    expect(ask).not.toHaveBeenCalled();
  });

  it("não fecha se a gravação pedida na pergunta não aconteceu", async () => {
    const { saver, pdf } = setup(null);
    pdf.fill("nome", "Ana");
    ask.mockResolvedValue("save");
    rust.saveEditedCopy.mockResolvedValue(null);
    expect(await saver.confirmClose()).toBe(false);
    expect(saver.modified).toBe(true);
  });

  it("a segunda pergunta do mesmo documento não se abre sobre a primeira", async () => {
    const { saver, pdf } = setup();
    pdf.fill("nome", "Ana");
    let answer = (_: string): void => undefined;
    ask.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const first = saver.confirmClose();
    expect(await saver.confirmClose()).toBe(false);
    answer("discard");
    expect(await first).toBe(true);
    expect(ask).toHaveBeenCalledTimes(1);
  });
});

describe("fechar a janela", () => {
  it("diz ao Rust que está atendendo antes de perguntar, e só fecha com tudo resolvido", async () => {
    const [one, two, intact] = [setup(), setup(), setup()];
    one.pdf.fill("nome", "Ana");
    two.pdf.fill("nome", "Bruno");
    const activate = vi.fn();
    const closer = new WindowCloser(
      () => [one, two, intact],
      () => two,
      activate,
    );

    ask.mockImplementation(async () => {
      expect(rust.acknowledgeClose).toHaveBeenCalled();
      return ask.mock.calls.length === 1 ? "discard" : null;
    });
    await closer.run();
    expect(activate.mock.calls, "o da tela primeiro, sem precisar ativá-lo").toEqual([[one]]);
    expect(rust.closeWindow).not.toHaveBeenCalled();

    ask.mockResolvedValue("save");
    await closer.run();
    expect(rust.saveDocument).toHaveBeenCalledTimes(2);
    expect(rust.closeWindow).toHaveBeenCalledTimes(1);
  });
});

describe("o que ainda se escreve ao salvar", () => {
  it("entra no documento antes de o arquivo ser gerado e antes da pergunta de fechar", async () => {
    const { saver, pdf, host } = setup();
    host.finishEditing.mockImplementation(() =>
      Promise.resolve().then(() => pdf.fill("comentário", "conferir")),
    );
    pdf.fill("nome", "Ana");
    expect(await saver.save()).toBe("saved");
    expect(text(rust.saveDocument.mock.lastCall?.[1])).toBe("Ana,conferir");

    const other = setup();
    other.host.finishEditing.mockImplementation(() =>
      Promise.resolve().then(() => other.pdf.fill("comentário", "conferir")),
    );
    ask.mockResolvedValue("discard");
    expect(await other.saver.confirmClose()).toBe(true);
    expect(ask, "o que estava por entrar seria perdido sem a pergunta").toHaveBeenCalledTimes(1);
  });
});

describe("desfazer e carregar o que já estava no arquivo", () => {
  it("desfazer tudo devolve o documento ao que era; depois de gravar, é outra alteração", async () => {
    const { saver, pdf } = setup();
    pdf.fill("realce", "x");
    pdf.undoAll();
    saver.undone();
    expect(saver.modified).toBe(false);

    pdf.fill("realce", "x");
    await saver.save();
    expect(saver.modified).toBe(false);
    pdf.undoAll();
    saver.undone();
    expect(saver.modified).toBe(true);
  });

  it("carregar uma anotação para editar não conta, e a alteração seguinte conta", () => {
    const { saver, pdf, host } = setup();
    saver.quietly(() => pdf.fill("do arquivo", "x"));
    expect(saver.modified).toBe(false);
    expect(host.changed).not.toHaveBeenCalled();
    pdf.fill("nova", "y");
    expect(saver.modified).toBe(true);
  });
});
