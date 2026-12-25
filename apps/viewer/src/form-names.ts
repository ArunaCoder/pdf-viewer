// O nome dos campos do formulário para o leitor de tela. O pdf.js põe a descrição do campo só na
// caixa em volta dele, e o que o autor não descreveu fica sem nome nenhum.

import type { EventBus, PDFDocumentProxy } from "./pdfjs";

const FIELDS = "section[class*='WidgetAnnotation'] :is(input, select, textarea, button, a)";

/** O que o pdf.js já leu dos campos para desenhá-los, pelo nome de cada um. */
type FieldObjects = Awaited<ReturnType<PDFDocumentProxy["getFieldObjects"]>>;

interface FieldObject {
  id?: string;
  exportValues?: string | null;
}

interface Known {
  name: string;
  /** No botão de um grupo, a opção que ele é. */
  option: string | null;
}

export function nameFormFields(bus: EventBus, read: () => Promise<FieldObjects>): void {
  bus.on("annotationlayerrendered", ({ source }: { source: { div: HTMLElement } }) => {
    const fields = [...source.div.querySelectorAll<HTMLElement>(FIELDS)];
    if (fields.length > 0) void nameAll(fields, read);
  });
}

async function nameAll(fields: HTMLElement[], read: () => Promise<FieldObjects>): Promise<void> {
  // Sem essa leitura, falta só a opção dos grupos e o nome dos botões.
  const known = byId(await read().catch(() => null));
  for (const field of fields) {
    if (field.hasAttribute("aria-label")) continue;
    const name = field.closest("section")?.title || ownName(field, known);
    if (name !== "") field.setAttribute("aria-label", name);
  }
}

/** O nome que o arquivo usa para o campo; na opção de um grupo, com a opção que ela é. */
function ownName(field: HTMLElement, known: Map<string | undefined, Known>): string {
  const own = known.get(field.closest("section")?.dataset.annotationId);
  const name = lastPart(field.getAttribute("name") ?? own?.name ?? "");
  const choice = field.getAttribute("type") === "radio" ? own?.option : null;
  return name !== "" && choice ? `${name}: ${choice}` : name;
}

/** Uma passada só pelos campos do documento, que podem ser muitos. */
function byId(objects: FieldObjects): Map<string | undefined, Known> {
  const known = new Map<string | undefined, Known>();
  for (const [name, widgets] of objects ?? []) {
    for (const widget of widgets as FieldObject[]) {
      known.set(widget.id, { name, option: widget.exportValues ?? null });
    }
  }
  return known;
}

/** `formulario[0].pagina1[0].nome[0]` é o campo `nome`. */
function lastPart(name: string): string {
  return (name.split(".").at(-1) ?? "").replace(/\[\d+\]$/, "");
}
