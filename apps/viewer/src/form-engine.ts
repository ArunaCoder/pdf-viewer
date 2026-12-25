// Os cálculos de um documento, do lado da página: um worker, uma pergunta por vez, e um prazo
// para cada uma. Passado o prazo, o worker é encerrado no meio do que estiver fazendo.

import type { EngineResult, EngineStart, EngineStep } from "./form-engine-core";

export type EngineRequest = { start: EngineStart } | { step: EngineStep };
export type EngineReply = { result: EngineResult } | { crashed: string };

/** Carregar o interpretador e ler o código do documento; num computador lento, segundos. */
const START_LIMIT_MS = 15_000;
/** As contas de um formulário levam milésimos. */
const STEP_LIMIT_MS = 5000;

export class FormEngine {
  private readonly worker = new Worker(new URL("./form-engine.worker.ts", import.meta.url), {
    type: "module",
  });
  /** Encerra a pergunta em curso, se houver uma. */
  private abandon: ((error: Error) => void) | null = null;
  private stopped = false;
  /** O que o código do documento fez ao começar. */
  readonly started: Promise<EngineResult>;

  constructor(start: EngineStart) {
    this.started = this.ask({ start }, START_LIMIT_MS);
    // Quem espera é a primeira conta; até lá, a falha não é um erro sem dono.
    this.started.catch(() => undefined);
  }

  /** Um passo por vez: quem chama espera o anterior. */
  async run(step: EngineStep): Promise<EngineResult> {
    await this.started;
    return this.ask({ step }, STEP_LIMIT_MS);
  }

  stop(): void {
    this.stopped = true;
    this.worker.terminate();
    this.abandon?.(new Error("the engine was stopped"));
  }

  private async ask(request: EngineRequest, limit: number): Promise<EngineResult> {
    if (this.stopped) throw new Error("the engine was stopped");
    const { worker } = this;
    const listening = new AbortController();
    const { signal } = listening;
    let timer = 0;
    try {
      const reply = await new Promise<EngineReply>((resolve, reject) => {
        this.abandon = reject;
        timer = window.setTimeout(() => reject(new Error("the time is up")), limit);
        worker.addEventListener("message", ({ data }) => resolve(data as EngineReply), { signal });
        worker.addEventListener("error", ({ message }) => reject(new Error(message)), { signal });
        worker.postMessage(request);
      });
      if ("crashed" in reply) throw new Error(reply.crashed);
      return reply.result;
    } catch (error) {
      this.stop();
      throw error;
    } finally {
      this.abandon = null;
      window.clearTimeout(timer);
      listening.abort();
    }
  }
}
