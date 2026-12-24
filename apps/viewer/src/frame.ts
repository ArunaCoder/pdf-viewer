// Mudanças que chegam em rajada e se desenham uma vez só.

/** `run` no próximo quadro, uma vez só, por mais que se peça antes dele. */
export function oncePerFrame(run: () => void): () => void {
  let pending = false;
  return () => {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      run();
    });
  };
}
