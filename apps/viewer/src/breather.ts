// Um trabalho longo em pedaços curtos, para a tela continuar respondendo enquanto ele corre.

/** Quanto se trabalha antes de devolver a vez: metade de um quadro, a 60 por segundo. */
const SLICE_MS = 8;

/** Chamada entre um passo e outro, espera a vez dos outros quando já se trabalhou o bastante. */
export type Breathe = () => Promise<void>;

export function createBreather(): Breathe {
  let started = performance.now();
  return async () => {
    if (performance.now() - started < SLICE_MS) return;
    // Rolar, digitar e desenhar a página passam na frente.
    await scheduler.postTask(() => undefined, { priority: "background" });
    started = performance.now();
  };
}
