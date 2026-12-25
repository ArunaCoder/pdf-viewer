// Os campos de um documento onde a pessoa os vê e onde o pdf.js os guarda para salvar e
// imprimir. Os cálculos leem o formulário daqui e escrevem nele por aqui.

import { el } from "./dom";
import type { FieldUpdate } from "./form-engine-core";
import { chosen, engineText, type FormField, type FormPlan, presented } from "./form-fields";
import { fieldElement } from "./form-isolation";
import { numberText } from "./form-numbers";

/** O que se usa do `annotationStorage` do pdf.js. */
export interface FieldStorage {
  getRawValue(id: string): unknown;
  setValue(id: string, value: object): void;
  remove(id: string): void;
}

interface Stored {
  value?: unknown;
  /** O texto que vai para a aparência do campo, quando não é o próprio valor. */
  formattedValue?: unknown;
}

/** Um campo como estava antes de a pessoa mexer nele. */
export interface Snapshot {
  id: string;
  text: string;
  stored: Stored | null;
}

/** O valor de um campo como o motor o escreve. */
export type EngineValue = string | string[];

type TextElement = HTMLInputElement | HTMLTextAreaElement;

export function isTextElement(element: unknown): element is TextElement {
  if (element instanceof HTMLTextAreaElement) return true;
  return element instanceof HTMLInputElement && ["text", "password"].includes(element.type);
}

export class FormScreen {
  /** O valor com que cada texto formatado foi guardado; com outro valor, o texto já não serve. */
  private readonly formats = new Map<string, string>();
  /** A mudança em curso na tela é daqui, e não da pessoa. */
  writing = false;

  constructor(
    private readonly root: HTMLElement,
    private readonly storage: FieldStorage,
  ) {}

  /** O texto que está no campo, na tela ou guardado. */
  text(id: string): string {
    const element = fieldElement(this.root, id);
    if (isTextElement(element)) return element.value;
    return asText(this.stored(id)?.value);
  }

  /** O valor do campo, na forma do motor. */
  value(plan: FormPlan, field: FormField): EngineValue {
    if (field.kind === "button") return this.marked(field);
    const stored = this.stored(field.widgets[0]?.id ?? "");
    if (stored?.value === undefined) return field.fileValue;
    if (Array.isArray(stored.value)) return stored.value.map(String);
    const text = asText(stored.value);
    if (field.kind === "choice") return text;
    // O que veio do motor já está escrito como ele escreve.
    if (typeof stored.formattedValue !== "string") return engineText(plan, field, text);
    return text !== "" && Number.isFinite(Number(text)) ? numberText(Number(text)) : text;
  }

  private marked(field: FormField): string {
    const isOn = ({ id, exportValue }: FormField["widgets"][number]): boolean => {
      const value = this.stored(id)?.value;
      return typeof value === "boolean" ? value : exportValue === field.fileValue;
    };
    return field.widgets.find(isOn)?.exportValue ?? "Off";
  }

  /** Se o campo já está como `update` o deixaria. */
  shows(plan: FormPlan, field: FormField, update: FieldUpdate): boolean {
    if (!sameValue(this.value(plan, field), engineValue(update))) return false;
    const stored = this.stored(field.widgets[0]?.id ?? "");
    const { formattedValue } = update;
    return stored === null || formattedValue === null || stored.formattedValue === formattedValue;
  }

  /**
   * Põe no campo, em toda página em que ele aparece, o que o motor respondeu, no que cabe nele.
   * `false` se não coube tudo: o motor conta com um valor que não é o do campo.
   */
  write(plan: FormPlan, field: FormField, update: FieldUpdate): boolean {
    if (field.kind === "text") return this.present(plan, field, update);
    if (field.kind === "choice") return this.choose(field, engineValue(update));
    const values = [engineValue(update)].flat();
    for (const { id, exportValue } of field.widgets) {
      const element = fieldElement(this.root, id);
      const on = values.includes(exportValue);
      if (element instanceof HTMLInputElement) element.checked = on;
      this.storage.setValue(id, { value: on });
    }
    return true;
  }

  private present(plan: FormPlan, field: FormField, update: FieldUpdate): boolean {
    const value = Array.isArray(update.value) ? update.value.join() : update.value;
    const { stored, formatted, whole } = presented(plan, field, value, update.formattedValue);
    this.writeText(field, formatted ?? stored);
    for (const { id } of field.widgets) this.keep(id, { value: stored, formattedValue: formatted });
    return whole;
  }

  private choose(field: FormField, value: EngineValue): boolean {
    const values = chosen(field, value);
    if (values === null) return false;
    for (const { id } of field.widgets) {
      const element = fieldElement(this.root, id);
      if (element instanceof HTMLSelectElement) select(element, values);
      this.storage.setValue(id, { value: field.choices.multiple ? values : (values[0] ?? "") });
    }
    return true;
  }

  private writeText(field: FormField, text: string): void {
    this.writing = true;
    try {
      for (const { id } of field.widgets) {
        const element = fieldElement(this.root, id);
        if (!isTextElement(element)) continue;
        element.value = text;
        // Sem o aviso, o pdf.js traria de volta, ao sair do campo, o texto que ele desenhou.
        element.dispatchEvent(new Event("input", { bubbles: true }));
        // O campo só de leitura mostra o desenho do arquivo até ganhar um valor novo.
        element.closest(".hasOwnCanvas")?.classList.add("sandboxModified");
      }
    } finally {
      this.writing = false;
    }
  }

  private keep(id: string, { value, formattedValue }: { value: string; formattedValue: unknown }) {
    this.storage.setValue(id, { value, formattedValue });
    if (typeof formattedValue === "string") this.formats.set(id, value);
    else this.formats.delete(id);
  }

  /** Esquece os textos formatados cujo valor a pessoa mudou: o salvo e o impresso os usariam. */
  dropOldFormats(): void {
    for (const [id, value] of this.formats) {
      if (this.stored(id)?.value === value) continue;
      this.formats.delete(id);
      this.storage.setValue(id, { formattedValue: null });
    }
  }

  snapshot(id: string): Snapshot {
    const stored = this.stored(id);
    return { id, text: this.text(id), stored: stored && { ...stored } };
  }

  /** Devolve o campo ao que era antes de a pessoa mexer nele. */
  restore(field: FormField, { text, stored }: Snapshot): void {
    this.writeText(field, text);
    for (const { id } of field.widgets) {
      if (stored === null) this.storage.remove(id);
      else {
        const { value, formattedValue = null } = stored;
        this.keep(id, { value: asText(value), formattedValue });
      }
    }
  }

  private stored(id: string): Stored | null {
    return (this.storage.getRawValue(id) as Stored | undefined) ?? null;
  }
}

export function sameValue(one: EngineValue | undefined, other: EngineValue): boolean {
  return JSON.stringify(one) === JSON.stringify(other);
}

/** O valor que veio do motor, na forma em que se compara com o da tela. */
export function engineValue({ value }: FieldUpdate): EngineValue {
  if (typeof value === "number") return numberText(value);
  return value ?? "";
}

function select(list: HTMLSelectElement, values: readonly string[]): void {
  if (list.multiple) {
    for (const option of list.options) option.selected = values.includes(option.value);
    return;
  }
  const [value] = values;
  const find = (): number => [...list.options].findIndex((option) => option.value === value);
  // O que se escreve na lista que aceita texto não está entre as opções dela.
  if (value !== undefined && find() < 0) {
    list.append(el("option", { text: value, attrs: { value } }));
  }
  // Sem nenhuma, a lista fica em branco; desmarcar uma por uma mostraria a primeira.
  list.selectedIndex = find();
}

function asText(value: unknown): string {
  return value === null || value === undefined ? "" : String(value);
}
