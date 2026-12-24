// As fotografias na leitura noturna: a página se inverte, e elas ficam como são.
//
// Quem inverte o desenho é o estilo (`styles/night.css`). Aqui, cada fotografia dele ganha por
// cima uma cópia, que o estilo não inverte.

import { el } from "./dom";
import type { EventBus, PDFPageProxy, PDFViewer } from "./pdfjs";
import type { PageView } from "./pdfjs-editor";
import { type Box, common, imageRegions, isPhoto, type Region, WHOLE_PAGE } from "./photo-regions";

/** Quantos pontos de lado se olham em cada imagem. */
const SAMPLE = 48;

const sample = el("canvas");
sample.width = SAMPLE;
sample.height = SAMPLE;

/** Um desenho da página e a parte dela que ele mostra. */
interface Drawing {
  canvas: HTMLCanvasElement;
  area: Box;
}

/** Copia para `target`, inteiro, o que `drawing` mostra em `box`; fora de `region`, nada. */
function paint(drawing: Drawing, box: Box, { corners }: Region, target: HTMLCanvasElement): void {
  const pencil = target.getContext("2d", { willReadFrequently: target === sample });
  if (!pencil) return;
  const { canvas, area } = drawing;
  const { width, height } = target;
  pencil.reset();
  // Sem suavizar, a cópia é ponto por ponto, e a letra miúda da amostra não vira um cinza de foto.
  pencil.imageSmoothingEnabled = false;
  if (corners) {
    pencil.beginPath();
    for (const [x, y] of corners) {
      pencil.lineTo(
        ((x - box.left) / (box.right - box.left)) * width,
        ((y - box.top) / (box.bottom - box.top)) * height,
      );
    }
    pencil.clip();
  }
  const across = canvas.width / (area.right - area.left);
  const down = canvas.height / (area.bottom - area.top);
  pencil.drawImage(
    canvas,
    (box.left - area.left) * across,
    (box.top - area.top) * down,
    (box.right - box.left) * across,
    (box.bottom - box.top) * down,
    0,
    0,
    width,
    height,
  );
}

/** Onde o pdf.js pôs as imagens do desenho que acabou de fazer de `page`. */
function takePlaces(page: PDFPageProxy): Float32Array {
  const places: unknown = page.imageCoordinates;
  // Ele só anota uma vez, e o desenho seguinte pode ter outro tamanho ou outra rotação.
  page.imageCoordinates = null;
  return places instanceof Float32Array ? places : new Float32Array();
}

/** As fotografias de `canvas`, o desenho de uma página inteira. */
function photosIn(canvas: HTMLCanvasElement, places: Float32Array): Region[] {
  return imageRegions(places).filter((region) => {
    paint({ canvas, area: WHOLE_PAGE }, region.box, region, sample);
    const pencil = sample.getContext("2d");
    return pencil !== null && isPhoto(pencil.getImageData(0, 0, SAMPLE, SAMPLE).data);
  });
}

/** As cópias das `photos` que aparecem em `drawing`, para pôr por cima dele. */
function copies(drawing: Drawing, photos: readonly Region[]): HTMLCanvasElement[] {
  const { canvas, area } = drawing;
  const across = canvas.width / (area.right - area.left);
  const down = canvas.height / (area.bottom - area.top);
  return photos.flatMap((photo) => {
    const seen = common(photo.box, area);
    // O pdf.js põe as bordas da imagem em pixels inteiros: as da cópia são as mesmas.
    const left = Math.round((seen.left - area.left) * across);
    const top = Math.round((seen.top - area.top) * down);
    const width = Math.round((seen.right - area.left) * across) - left;
    const height = Math.round((seen.bottom - area.top) * down) - top;
    if (width <= 0 || height <= 0) return [];
    const box = {
      left: area.left + left / across,
      top: area.top + top / down,
      right: area.left + (left + width) / across,
      bottom: area.top + (top + height) / down,
    };
    const spared = el("canvas", { class: "night-photo", attrs: { role: "presentation" } });
    spared.width = width;
    spared.height = height;
    paint(drawing, box, photo, spared);
    spared.style.left = percent(box.left);
    spared.style.top = percent(box.top);
    spared.style.width = percent(box.right - box.left);
    spared.style.height = percent(box.bottom - box.top);
    return [spared];
  });
}

function percent(part: number): string {
  return `${part * 100}%`;
}

/** As cópias das fotografias da miniatura que acabou de ser desenhada em `canvas`. */
export function sparedPhotos(page: PDFPageProxy, canvas: HTMLCanvasElement): HTMLCanvasElement[] {
  return copies({ canvas, area: WHOLE_PAGE }, photosIn(canvas, takePlaces(page)));
}

/** O que o pdf.js sabe de uma página do visualizador, além do que o editor usa. */
interface DrawnPage extends PageView {
  readonly canvas: HTMLCanvasElement | null;
  readonly pdfPage: PDFPageProxy | null;
  /** O desenho mais fino da parte à vista, quando a página ampliada não cabe num só. */
  readonly detailView: { readonly canvas: HTMLCanvasElement | null } | null;
  /** A cópia que ele guarda do que anotou em `pdfPage`; sem ela, anota de novo. */
  imageCoordinates: unknown;
}

/** O que se guarda de uma página desenhada. */
interface Spared {
  places: Float32Array;
  photos: readonly Region[];
  page: HTMLCanvasElement[];
  detail: HTMLCanvasElement[];
}

export class NightPhotos {
  private on = false;
  private readonly pages = new Map<DrawnPage, Spared>();

  constructor(viewer: PDFViewer, bus: EventBus) {
    bus.on(
      "pagerendered",
      (event: { pageNumber: number; cssTransform: boolean; isDetailView: boolean }) => {
        const view = viewer.getPageView(event.pageNumber - 1) as DrawnPage | undefined;
        if (!view || event.cssTransform) return;
        if (event.isDetailView) this.spareDetail(view);
        else this.drawn(view);
      },
    );
    // Até a página girada ser desenhada de novo, as cópias estariam no lugar errado.
    bus.on("rotationchanging", () => this.dropCopies());
  }

  /** A leitura noturna foi ligada ou desligada. */
  setOn(on: boolean): void {
    if (on === this.on) return;
    this.on = on;
    if (on) for (const view of this.pages.keys()) this.sparePage(view);
    else this.dropCopies();
  }

  private drawn(view: DrawnPage): void {
    // As páginas de que o visualizador já se desfez.
    for (const [old, spared] of this.pages) {
      if (old.canvas) continue;
      drop(spared);
      this.pages.delete(old);
    }
    if (!view.pdfPage) return;
    const before = this.pages.get(view);
    if (before) drop(before);
    this.pages.set(view, {
      places: takePlaces(view.pdfPage),
      photos: [],
      page: [],
      detail: [],
    });
    view.imageCoordinates = null;
    if (this.on) this.sparePage(view);
  }

  private dropCopies(): void {
    for (const spared of this.pages.values()) drop(spared);
  }

  private sparePage(view: DrawnPage): void {
    const spared = this.pages.get(view);
    const { canvas } = view;
    // Numa página por vez, a seguinte é desenhada antes de entrar na tela: basta que o desenho
    // já esteja na folha dela.
    if (!spared || !canvas?.parentNode) return;
    spared.photos = photosIn(canvas, spared.places);
    spared.page = copies({ canvas, area: WHOLE_PAGE }, spared.photos);
    canvas.after(...spared.page);
    this.spareDetail(view);
  }

  private spareDetail(view: DrawnPage): void {
    const spared = this.pages.get(view);
    const canvas = view.detailView?.canvas;
    if (!spared || !canvas?.parentNode) return;
    for (const copy of spared.detail) release(copy);
    const share = (side: "left" | "top" | "width" | "height"): number =>
      Number.parseFloat(canvas.style[side]) / 100;
    const [left, top] = [share("left"), share("top")];
    const area = { left, top, right: left + share("width"), bottom: top + share("height") };
    spared.detail = copies({ canvas, area }, spared.photos);
    (spared.page.at(-1) ?? canvas).after(...spared.detail);
  }
}

function drop(spared: Spared): void {
  for (const copy of [...spared.page, ...spared.detail]) release(copy);
  spared.photos = [];
  spared.page = [];
  spared.detail = [];
}

/** Zerar a tela devolve a memória dela na hora, sem esperar a coleta de lixo. */
function release(canvas: HTMLCanvasElement): void {
  canvas.width = 0;
  canvas.height = 0;
  canvas.remove();
}
