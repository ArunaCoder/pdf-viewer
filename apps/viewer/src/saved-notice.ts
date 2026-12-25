// O aviso do que se acabou de gravar, com o caminho até ele. O webview só tem o id do lugar: quem
// sabe onde o arquivo está, e o mostra, é o Rust.

import { showSaved, toFailure } from "./ipc";
import { type ToastAction, type ToastKind, toast } from "./ui";

/**
 * Avisa que se gravou, com `actions` e "Mostrar na pasta" nos botões; sem ele, quando nada foi
 * gravado e `place` é `null`.
 */
export function savedToast(
  kind: ToastKind,
  text: string,
  place: number | null,
  ...actions: ToastAction[]
): void {
  const reveal = place === null ? [] : [{ label: "Mostrar na pasta", run: () => void show(place) }];
  toast(kind, text, [...actions, ...reveal]);
}

async function show(place: number): Promise<void> {
  try {
    await showSaved(place);
  } catch (error) {
    toast("error", toFailure(error).message);
  }
}
