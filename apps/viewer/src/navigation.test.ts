import { beforeEach, describe, expect, it, vi } from "vitest";

import { Navigation } from "./navigation";
import type { EventBus, PDFLinkService, PDFViewer } from "./pdfjs";

vi.mock("./pdfjs", () => ({ viewerLib: { EventBus: class {} } }));

/** A parte do histórico que o pdf.js chama ao seguir um link. */
interface LinkHistory {
  pushCurrentPosition(): void;
  push(jump: { pageNumber: number }): void;
}

/** A navegação de um documento de doze páginas, com o texto de cada uma por aparecer. */
function mount() {
  const listeners = new Map<string, (event: object) => void>();
  const texts = new Map<number, HTMLElement>();
  let history: LinkHistory | null = null;
  const navigation = new Navigation(
    {
      on: (name: string, listener: (event: object) => void) => listeners.set(name, listener),
    } as unknown as EventBus,
    {
      setHistory: (given: LinkHistory) => {
        history = given;
      },
    } as unknown as PDFLinkService,
    {
      currentScaleValue: "1",
      update: () => undefined,
      getPageView: (index: number) => {
        const div = texts.get(index + 1);
        return div && { textLayer: { div } };
      },
    } as unknown as PDFViewer,
    () => undefined,
  );
  listeners.get("updateviewarea")?.({ location: { pageNumber: 1, left: 0, top: 800 } });
  return {
    navigation,
    /** Segue um link para `page`, como o pdf.js faz. */
    follow(page: number): void {
      history?.pushCurrentPosition();
      history?.push({ pageNumber: page });
    },
    /** O texto de `page` termina de ser desenhado. */
    draw(page: number): HTMLElement {
      const text = document.createElement("div");
      text.tabIndex = 0;
      document.body.append(text);
      texts.set(page, text);
      listeners.get("textlayerrendered")?.({ pageNumber: page });
      return text;
    },
  };
}

function control(tag: "a" | "input"): HTMLElement {
  const element = document.createElement(tag);
  element.tabIndex = 0;
  document.body.append(element);
  element.focus();
  return element;
}

beforeEach(() => document.body.replaceChildren());

describe("o foco depois de um link", () => {
  it("vai ao texto da página de destino quando ele aparece", () => {
    const { follow, draw } = mount();
    control("a");
    follow(9);
    const text = draw(9);
    expect(document.activeElement).toBe(text);
  });

  it("vai também quando a página de onde o link saiu já foi descartada", () => {
    const { follow, draw } = mount();
    const link = control("a");
    follow(9);
    link.remove();
    const text = draw(9);
    expect(document.activeElement).toBe(text);
  });

  it("não é tirado de quem já foi a outro lugar, como o campo de página", () => {
    const { follow, draw } = mount();
    control("a");
    follow(9);
    const field = control("input");
    draw(9);
    expect(document.activeElement).toBe(field);
  });

  it("não vai mais à página do link depois de outro salto", () => {
    const { navigation, follow, draw } = mount();
    const link = control("a");
    follow(9);
    navigation.leave();
    draw(9);
    expect(document.activeElement).toBe(link);
  });
});
