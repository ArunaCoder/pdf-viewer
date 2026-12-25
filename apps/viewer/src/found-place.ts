// Onde a busca deixa quem lê. A ocorrência em destaque é só cor: ao sair da busca ela vira a
// seleção do texto, como nos navegadores, e o foco vai ao trecho, que é por onde o leitor de tela
// e o Tab seguem.

/** Um ponto do texto da página: o trecho que o pdf.js pôs na camada de texto e a posição nele. */
interface TextPoint {
  line: HTMLElement;
  offset: number;
}

export interface FoundPlace {
  start: TextPoint;
  end: TextPoint;
}

/** A ocorrência em destaque; `null` se não há uma ou se a leitura já rolou para longe dela. */
export function foundPlace(container: HTMLElement): FoundPlace | null {
  const marks = [...container.querySelectorAll<HTMLElement>(".textLayer .highlight.selected")];
  const [first, last] = [marks[0], marks.at(-1)];
  if (!first || !last || !isInView(first, container)) return null;
  const end = pointAt(last);
  return {
    start: pointAt(first),
    end: { line: end.line, offset: end.offset + (last.textContent?.length ?? 0) },
  };
}

/** Seleciona o trecho e leva o foco a ele, sem rolar. O destaque já saiu do texto. */
export function landOn({ start, end }: FoundPlace): void {
  const [from, to] = [start.line.firstChild, end.line.firstChild];
  if (from && to) document.getSelection()?.setBaseAndExtent(from, start.offset, to, end.offset);
  const { line } = start;
  line.tabIndex = -1;
  line.addEventListener("blur", () => line.removeAttribute("tabindex"), { once: true });
  line.focus({ preventScroll: true });
}

/** O destaque é um pedaço do trecho ou, no meio de uma ocorrência longa, ele inteiro. */
function pointAt(mark: HTMLElement): TextPoint {
  const line = mark.classList.contains("appended") ? mark.parentElement : null;
  if (!line) return { line: mark, offset: 0 };
  let offset = 0;
  for (let node = mark.previousSibling; node; node = node.previousSibling) {
    offset += node.textContent?.length ?? 0;
  }
  return { line, offset };
}

function isInView(mark: HTMLElement, container: HTMLElement): boolean {
  const [inner, outer] = [mark.getBoundingClientRect(), container.getBoundingClientRect()];
  return (
    inner.bottom > outer.top &&
    inner.top < outer.bottom &&
    inner.right > outer.left &&
    inner.left < outer.right
  );
}
