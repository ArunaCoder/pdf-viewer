// O worker que roda os cálculos de um documento. Um por documento, para um não ver nem travar
// os outros, e fora da página, para o app poder encerrá-lo a qualquer hora.

import type { EngineReply, EngineRequest } from "./form-engine";
import { type EngineStart, FormEngineCore, type SandboxModule } from "./form-engine-core";

/** Quanto o interpretador pode crescer: um formulário grande ocupa uns 10 MB. */
const MAX_MEMORY = 128 * 1024 * 1024;
const WASM_PAGE = 64 * 1024;
const SANDBOX_URL = "/pdfjs/pdf.sandbox.mjs";

/** O interpretador pede memória por aqui; negada, o código do documento é que falha. */
function limitMemory(): void {
  const memory = WebAssembly.Memory.prototype;
  const { grow } = memory;
  memory.grow = function limited(this: WebAssembly.Memory, pages: number): number {
    if (this.buffer.byteLength + pages * WASM_PAGE > MAX_MEMORY) {
      throw new RangeError("the document needs too much memory");
    }
    return grow.call(this, pages);
  };
}

async function start(data: EngineStart) {
  limitMemory();
  const module = (await import(/* @vite-ignore */ SANDBOX_URL)) as SandboxModule;
  return FormEngineCore.start(module, "/pdfjs/wasm/", data);
}

let engine: ReturnType<typeof start> | null = null;

async function answer(request: EngineRequest): Promise<EngineReply> {
  if ("start" in request) {
    engine = start(request.start);
    return { result: (await engine).opened };
  }
  if (engine === null) throw new Error("the engine was not started");
  return { result: (await engine).run(request.step) };
}

self.addEventListener("message", ({ data }: MessageEvent<EngineRequest>) => {
  answer(data)
    // Só o tipo do erro: a mensagem pode trazer texto do documento, e isto vai para o log.
    .catch(
      (error: unknown): EngineReply => ({ crashed: error instanceof Error ? error.name : "?" }),
    )
    .then((reply) => self.postMessage(reply));
});
