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
const showProgress = vi.hoisted(() => vi.fn());

vi.mock("./ipc", async (original) => ({ ...(await original<object>()), ...rust }));
vi.mock("./dialogs", () => ({ ask }));
vi.mock("./ui", () => ({
  toast,
  showProgress,
  withProgress: (_: string, work: unknown) => work,
}));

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
  const info: DocumentInfo = { id: 7, name: "a.pdf", size: 10, path, parentId: null, view: null };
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

/** Um disco em que cada gravação do original espera o teste mandar terminar. */
function slowDisk() {
  const contents: string[] = [];
  let finish = (): void => undefined;
  rust.saveDocument.mockImplementation((_: number, bytes: Uint8Array) => {
    contents.push(text(bytes));
    return new Promise((resolve) => {
      finish = () => resolve({ path: "C:\\Documentos\\a.pdf", place: 1, original: true });
    });
  });
  return {
    contents,
    writing: (count: number) => vi.waitFor(() => expect(contents).toHaveLength(count)),
    finish: () => finish(),
  };
}

const text = (bytes: unknown): string => new TextDecoder().decode(bytes as Uint8Array);
const saved: SavedFile = { path: "D:\\copia.pdf", place: 3, original: false };

beforeEach(() => {
  vi.resetAllMocks();
  for (const command of Object.values(rust)) command.mockResolvedValue(undefined);
  rust.saveDocument.mockResolvedValue({ path: "C:\\Documentos\\a.pdf", place: 1, original: true });
  rust.saveEditedCopy.mockResolvedValue(saved);
  rust.saveDocumentCopy.mockResolvedValue(saved);
  rust.closeWindow.mockResolvedValue({ state: "closed" });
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
    // A mesma pasta, por uma unidade de rede: quem reconhece o arquivo é o Rust.
    rust.saveEditedCopy.mockResolvedValue({ path: "Z:\\a.pdf", place: 2, original: true });
    pdf.fill("nome", "Ana");
    await saver.saveCopy();
    expect(saver.canSave).toBe(false);
    expect(host.written).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenLastCalledWith("success", `Alterações salvas em ${info.name}.`);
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

describe("salvar durante uma gravação", () => {
  it("o segundo pedido leva o que se digitou depois do primeiro, e só então está tudo salvo", async () => {
    const { saver, pdf } = setup();
    const disk = slowDisk();
    pdf.fill("nome", "Ana");
    const first = saver.save();
    await disk.writing(1);
    pdf.fill("nome", "Ana Lima");
    const second = saver.save();
    const third = saver.save();
    disk.finish();
    expect(await first).toBe("saved");
    await disk.writing(2);
    expect(toast, "ainda falta o que veio depois").not.toHaveBeenCalled();
    disk.finish();
    expect(await Promise.all([second, third])).toEqual(["saved", "saved"]);

    expect(disk.contents).toEqual(["Ana", "Ana Lima"]);
    expect(saver.modified).toBe(false);
    expect(saver.saving).toBe(false);
    expect(toast.mock.calls).toEqual([["success", "Alterações salvas em a.pdf."]]);
  });

  it("sem segundo pedido, o que ficou de fora é dito", async () => {
    const { saver, pdf } = setup();
    const disk = slowDisk();
    pdf.fill("nome", "Ana");
    const saving = saver.save();
    await disk.writing(1);
    pdf.fill("nome", "Ana Lima");
    disk.finish();
    expect(await saving).toBe("saved");
    expect(disk.contents).toEqual(["Ana"]);
    expect(saver.modified).toBe(true);
    expect(toast.mock.calls).toEqual([["warning", expect.stringContaining("Salve de novo")]]);
  });

  it("pedido durante a cópia, grava no original mesmo sem alteração nova", async () => {
    const { saver, pdf } = setup();
    pdf.fill("nome", "Ana");
    await Promise.all([saver.saveCopy(), saver.save()]);
    expect(rust.saveEditedCopy).toHaveBeenCalledTimes(1);
    expect(rust.saveDocument).toHaveBeenCalledTimes(1);
    expect(saver.canSave).toBe(false);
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

  it("o que se digita enquanto o fechamento salva também vai para o arquivo", async () => {
    const { saver, pdf } = setup();
    const disk = slowDisk();
    pdf.fill("nome", "Ana");
    ask.mockResolvedValue("save");
    const closing = saver.confirmClose();
    await disk.writing(1);
    pdf.fill("nome", "Ana Lima");
    disk.finish();
    await disk.writing(2);
    disk.finish();
    expect(await closing).toBe(true);
    expect(disk.contents).toEqual(["Ana", "Ana Lima"]);
    expect(saver.modified).toBe(false);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("a cópia pergunta de novo pelo que se digitou enquanto ela era gravada", async () => {
    const { saver, pdf } = setup(null);
    pdf.fill("nome", "Ana");
    ask.mockResolvedValueOnce("save").mockResolvedValueOnce(null);
    rust.saveEditedCopy.mockImplementation(async () => {
      pdf.fill("nome", "Ana Lima");
      return saved;
    });
    expect(await saver.confirmClose(), "cancelar a segunda pergunta mantém a aba").toBe(false);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(rust.saveEditedCopy).toHaveBeenCalledTimes(1);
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

  it("a alteração feita num documento já resolvido, enquanto outro grava, é outra pergunta", async () => {
    const [one, two] = [setup(), setup()];
    one.pdf.fill("nome", "Ana");
    two.pdf.fill("nome", "Bruno");
    const closer = new WindowCloser(
      () => [one, two],
      () => one,
      () => undefined,
    );
    const answers: string[] = [];
    ask.mockImplementation(async () => {
      const answer = answers.length === 1 ? "save" : "discard";
      answers.push(answer);
      return answer;
    });
    rust.saveDocument.mockImplementation(async () => {
      one.saver.touch();
      return { path: "C:\\Documentos\\a.pdf", place: 1, original: true };
    });
    await closer.run();
    expect(answers, "o primeiro, o segundo e o primeiro outra vez").toEqual([
      "discard",
      "save",
      "discard",
    ]);
    expect(rust.closeWindow).toHaveBeenCalledTimes(1);
  });

  describe("com um arquivo sendo gravado", () => {
    const writing = { state: "writing", names: ["contrato.pdf"] };
    const ended = vi.fn();

    beforeEach(() => showProgress.mockReturnValue({ update: vi.fn(), end: ended }));

    function closerOf(...tabs: ReturnType<typeof setup>[]): WindowCloser<ReturnType<typeof setup>> {
      return new WindowCloser(
        () => tabs,
        () => tabs[0] ?? null,
        () => undefined,
      );
    }

    it("a gravação que termina logo não vira pergunta", async () => {
      rust.closeWindow.mockResolvedValueOnce({ state: "retry" });
      await closerOf(setup()).run();
      expect(rust.closeWindow.mock.calls).toEqual([[false], [false]]);
      expect(ask).not.toHaveBeenCalled();
    });

    it("o que se altera enquanto se espera por ela também é perguntado", async () => {
      const tab = setup();
      rust.closeWindow.mockImplementationOnce(async () => {
        tab.pdf.fill("nome", "Ana");
        return { state: "retry" };
      });
      ask.mockResolvedValue(null);
      await closerOf(tab).run();
      expect(ask).toHaveBeenCalledTimes(1);
      expect(rust.closeWindow).toHaveBeenCalledTimes(1);
    });

    it("a que falhou deixa a janela aberta, com o aviso dela", async () => {
      rust.closeWindow.mockResolvedValue({ state: "failed" });
      await closerOf(setup()).run();
      expect(rust.closeWindow.mock.calls).toEqual([[false]]);
      expect(ask).not.toHaveBeenCalled();
    });

    it("a demorada diz o que grava, e a pessoa escolhe esperar, interromper ou ficar", async () => {
      rust.closeWindow
        .mockResolvedValueOnce(writing)
        .mockResolvedValueOnce(writing)
        .mockResolvedValueOnce({ state: "retry" });
      ask.mockResolvedValueOnce("wait");
      const closer = closerOf(setup());
      await closer.run();
      expect(ask.mock.calls[0]?.[0].subtitle).toBe("contrato.pdf");
      expect(ask, "quem escolheu esperar não é perguntado de novo").toHaveBeenCalledTimes(1);
      expect(showProgress.mock.calls[0]?.[0]).toContain("contrato.pdf");
      expect(ended).toHaveBeenCalled();
      expect(rust.closeWindow.mock.calls).toEqual([[false], [false], [false], [false]]);

      rust.closeWindow.mockClear();
      rust.closeWindow.mockResolvedValueOnce(writing);
      ask.mockResolvedValueOnce("interrupt");
      await closer.run();
      expect(rust.closeWindow.mock.calls).toEqual([[false], [true]]);

      rust.closeWindow.mockClear();
      rust.closeWindow.mockResolvedValueOnce(writing);
      ask.mockResolvedValueOnce(null);
      await closer.run();
      expect(rust.closeWindow.mock.calls).toEqual([[false]]);
    });

    it("insistir em fechar enquanto se espera pergunta outra vez", async () => {
      const closer = closerOf(setup());
      rust.closeWindow.mockResolvedValueOnce(writing).mockImplementationOnce(async () => {
        await closer.run();
        return writing;
      });
      ask.mockResolvedValueOnce("wait").mockResolvedValueOnce("interrupt");
      await closer.run();
      expect(ask).toHaveBeenCalledTimes(2);
      expect(rust.closeWindow.mock.calls).toEqual([[false], [false], [true]]);
    });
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
