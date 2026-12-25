// Marcar um retângulo sobre as páginas com o mouse: a área a ampliar, a região a copiar.

import { el } from "./dom";
import { isTypingTarget } from "./typing-target";
import { hasLayer } from "./ui";

export interface AreaRequest {
  /** O que a pessoa lê enquanto escolhe. */
  hint: string;
  /** O que o Enter escolhe, para quem não usa o mouse; sem isto, ele não faz nada. */
  whole?: () => DOMRect | null;
}

/** Abaixo disto, em pixels, foi um clique, e não um arrasto. */
const MIN_SIDE = 6;

/** O ponto `value` sem passar das pontas. */
function within(value: number, start: number, length: number): number {
  return Math.min(Math.max(value, start), start + length);
}

/**
 * Espera a pessoa arrastar um retângulo em `container` e o devolve em pixels da janela; `null`
 * se ela desistiu ou se `leaving` terminou. Enquanto isso a roda continua rolando, mesmo com o
 * retângulo pela metade: ele fica preso à página.
 */
export function pickArea(
  container: HTMLElement,
  { hint, whole }: AreaRequest,
  leaving: AbortSignal,
): Promise<DOMRect | null> {
  const mark = el("div", { class: "area-mark" });
  const note = el("div", { class: "area-hint", attrs: { role: "status" } });
  const work = new AbortController();
  const { signal } = work;
  /** Onde o arrasto começou, no conteúdo que rola. */
  let start: { x: number; y: number } | null = null;
  /** O ponteiro, na janela. */
  let pointer = { x: 0, y: 0 };

  const area = (): DOMRect => {
    const box = container.getBoundingClientRect();
    const x = within(pointer.x, box.left, container.clientWidth);
    const y = within(pointer.y, box.top, container.clientHeight);
    const fromX = (start?.x ?? 0) - container.scrollLeft + box.left;
    const fromY = (start?.y ?? 0) - container.scrollTop + box.top;
    return new DOMRect(
      Math.min(x, fromX),
      Math.min(y, fromY),
      Math.abs(x - fromX),
      Math.abs(y - fromY),
    );
  };
  const draw = (): void => {
    if (!start) return;
    const box = container.getBoundingClientRect();
    const { left, top, width, height } = area();
    mark.style.left = `${left - box.left + container.scrollLeft}px`;
    mark.style.top = `${top - box.top + container.scrollTop}px`;
    mark.style.width = `${width}px`;
    mark.style.height = `${height}px`;
    mark.hidden = false;
  };
  /** Se o foco saiu da página para outra coisa, como um botão da barra: o Enter é dela. */
  const isElsewhere = (target: EventTarget | null): boolean =>
    target instanceof Element && target !== document.body && !container.contains(target);
  const drop = (): void => {
    start = null;
    mark.hidden = true;
  };

  return new Promise((resolve) => {
    const finish = (picked: DOMRect | null): void => {
      work.abort();
      mark.remove();
      note.remove();
      container.classList.remove("picking");
      resolve(picked);
    };
    if (leaving.aborted) {
      resolve(null);
      return;
    }
    // Na captura: o arrasto é da escolha, e não da mão, da anotação ou da seleção de texto.
    const listen = { capture: true, signal };
    container.addEventListener(
      "pointerdown",
      (event) => {
        if (event.button !== 0) return;
        event.stopImmediatePropagation();
        const box = container.getBoundingClientRect();
        // A barra de rolagem continua sendo dela.
        if (event.clientX >= box.left + container.clientWidth) return;
        if (event.clientY >= box.top + container.clientHeight) return;
        container.setPointerCapture(event.pointerId);
        pointer = { x: event.clientX, y: event.clientY };
        start = {
          x: event.clientX - box.left + container.scrollLeft,
          y: event.clientY - box.top + container.scrollTop,
        };
      },
      listen,
    );
    container.addEventListener(
      "mousedown",
      (event) => {
        event.stopImmediatePropagation();
        if (event.target === container && event.button === 0 && start) event.preventDefault();
      },
      listen,
    );
    container.addEventListener(
      "pointermove",
      (event) => {
        pointer = { x: event.clientX, y: event.clientY };
        draw();
      },
      listen,
    );
    container.addEventListener("scroll", draw, listen);
    container.addEventListener(
      "pointerup",
      (event) => {
        if (!start) return;
        event.stopImmediatePropagation();
        const picked = area();
        if (picked.width >= MIN_SIDE && picked.height >= MIN_SIDE) finish(picked);
        else drop();
      },
      listen,
    );
    container.addEventListener("pointercancel", drop, listen);
    window.addEventListener(
      "keydown",
      (event) => {
        if (hasLayer() || isTypingTarget(event.target)) return;
        if (event.key === "Escape") finish(null);
        else if (event.key === "Enter" && whole && !isElsewhere(event.target)) finish(whole());
        else return;
        event.preventDefault();
        event.stopPropagation();
      },
      listen,
    );
    leaving.addEventListener("abort", () => finish(null), { signal });
    mark.hidden = true;
    container.classList.add("picking");
    container.append(mark);
    container.after(note);
    // Depois de estar na página: o leitor de tela só anuncia o que muda numa região que já via.
    window.requestAnimationFrame(() => {
      note.textContent = hint;
    });
  });
}
