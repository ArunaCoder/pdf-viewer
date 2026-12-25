// O nome dos campos do formulário para o leitor de tela. O pdf.js põe a descrição do campo só na
// caixa em volta dele, e o que o autor não descreveu fica sem nome nenhum.

import type { EventBus, PDFDocumentProxy } from "./pdfjs";

const FIELDS = "section[class*='WidgetAnnotation'] :is(input, select, textarea, button, a)";

/** O que o pdf.js já leu dos campos para desenhá-los, pelo nome de cada um. */
type FieldObjects = Awaited<ReturnType<PDFDocumentProxy["getFieldObjects"]>>;

interface FieldObject {
  id?: string;
  /** No botão de um grupo, a opção que ele é. */
  exportValues?: string | null;
}

export function nameFormFields(bus: EventBus, read: () => Promise<FieldObjects>): void {
  bus.on("annotationlayerrendered", ({ source }: { source: { div: HTMLElement } }) => {
    const fields = [...source.div.querySelectorAll<HTMLElement>(FIELDS)];
    if (fields.length > 0) void nameAll(fields, read);
  });
}

async function nameAll(fields: HTMLElement[], read: () => Promise<FieldObjects>): Promise<void> {
  // Sem essa leitura, falta só a opção dos grupos e o nome dos botões.
  const objects = await read().catch(() => null);
  for (const field of fields) {
    if (field.hasAttribute("aria-label")) continue;
    const name = field.closest("section")?.title || ownName(field, objects);
    if (name !== "") field.setAttribute("aria-label", name);
  }
}

/** O nome que o arquivo usa para o campo; na opção de um grupo, com a opção que ela é. */
function ownName(field: HTMLElement, objects: FieldObjects): string {
  const id = field.closest("section")?.dataset.annotationId;
  const [fullName, own] = find(objects, id);
  const name = lastPart(field.getAttribute("name") ?? fullName);
  const choice = field.getAttribute("type") === "radio" ? own.exportValues : null;
  return name !== "" && choice ? `${name}: ${choice}` : name;
}

function find(objects: FieldObjects, id: string | undefined): [name: string, FieldObject] {
  for (const [name, widgets] of objects ?? []) {
    const own = (widgets as FieldObject[]).find((widget) => widget.id === id);
    if (own) return [name, own];
  }
  return ["", {}];
}

/** `formulario[0].pagina1[0].nome[0]` é o campo `nome`. */
function lastPart(name: string): string {
  return (name.split(".").at(-1) ?? "").replace(/\[\d+\]$/, "");
}
