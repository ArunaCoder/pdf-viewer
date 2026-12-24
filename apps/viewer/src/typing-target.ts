// Quem está com o foco é um lugar onde se digita? Lá as teclas são do campo, não do app.

/** Os `<input>` que não recebem texto: neles uma letra não escreve nada. */
const NOT_TEXT = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

/** Campo de texto, lista (que se escolhe digitando a inicial) ou conteúdo editável. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (target instanceof HTMLInputElement) return !NOT_TEXT.has(target.type);
  return (
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}
