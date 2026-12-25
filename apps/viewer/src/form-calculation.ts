// Os formulários que calculam: quando a pessoa termina de mudar um campo, o código que o PDF traz
// confere e formata o valor dele e refaz os totais.
//
// Esse código veio do arquivo, e o arquivo é entrada hostil. A régua:
//
// - ele corre num interpretador isolado, num worker por documento (`form-engine.ts`), que só
//   conhece os campos do formulário;
// - só o valor e o texto dos campos saem de lá; o resto que ele peça não acontece;
// - ele só começa quando a pessoa muda um campo: abrir um documento não roda nada nem o altera;
// - passou do prazo, é encerrado, e a pessoa é avisada;
// - num documento assinado ele não roda.

import { error as logError } from "@tauri-apps/plugin-log";

import { FormEngine } from "./form-engine";
import type { EngineResult, EngineStep, FieldUpdate } from "./form-engine-core";
import {
  changeEvents,
  engineText,
  type FieldObject,
  type FormField,
  type FormPlan,
  formPlan,
  hasEffect,
  refusal,
} from "./form-fields";
import { fieldId } from "./form-isolation";
import { CalculationNotice, type CalculationProblem } from "./form-notice";
import {
  type EngineValue,
  engineValue,
  FormScreen,
  isTextElement,
  type Snapshot,
  sameValue,
} from "./form-screen";
import type { PDFDocumentProxy } from "./pdfjs";
import type { SignedState } from "./saving";
import { toast } from "./ui";

/** O valor de uma caixa ou opção desmarcada, no PDF. */
const OFF = "Off";

export interface CalculationHost {
  /** Se a pessoa deixa os formulários calcularem. */
  enabled(): boolean;
  /** Se o documento é assinado, quando já se souber. */
  signed(): Promise<SignedState>;
  /** Um valor recusado voltou ao que era. */
  undone(): void;
}

/** Um campo que a pessoa terminou de mudar. */
interface Change {
  id: string;
  /** O que ela escreveu; `null` no campo que não é de texto, que já diz o que vale. */
  text: string | null;
  before: Snapshot | null;
}

/** O campo que mudou, com o valor que o motor vai conferir. */
interface Source {
  field: FormField;
  value: EngineValue;
}

export class FormCalculator {
  readonly notice = new CalculationNotice();
  private readonly lifetime = new AbortController();
  private pdf: PDFDocumentProxy | null = null;
  private screen: FormScreen | null = null;
  private planned: Promise<FormPlan | null> | null = null;
  private engine: FormEngine | null = null;
  /** O código do documento passou do prazo: não roda mais. */
  private stopped = false;
  /** O que o motor acha que cada campo vale. */
  private readonly known = new Map<string, EngineValue>();
  /** Os campos em que a pessoa ainda escreve. */
  private readonly typing = new Set<string>();
  private before: Snapshot | null = null;
  /** As mudanças, uma por vez: cada conta parte do que a anterior deixou. */
  private queue: Promise<void> | null = null;

  constructor(
    private readonly root: HTMLElement,
    private readonly host: CalculationHost,
  ) {
    const { signal } = this.lifetime;
    // Na volta, depois de o pdf.js ter guardado o valor novo.
    root.addEventListener("focusin", ({ target }) => this.remember(target), { signal });
    root.addEventListener("input", ({ target }) => this.typed(target), { signal });
    root.addEventListener("change", ({ target }) => this.changed(target), { signal });
    root.addEventListener("click", ({ target }) => this.clicked(target), { signal });
  }

  attach(pdf: PDFDocumentProxy): void {
    this.pdf = pdf;
    this.screen = new FormScreen(this.root, pdf.annotationStorage);
  }

  destroy(): void {
    this.lifetime.abort();
    this.pdf = null;
    this.engine?.stop();
    this.engine = null;
  }

  /**
   * Leva aos cálculos o que a pessoa ainda escreve e espera os que faltam: é preciso antes de
   * salvar, imprimir e fechar. `null` quando não sobra nada a esperar.
   */
  finish(): Promise<void> | null {
    for (const id of this.typing) this.commit(id);
    return this.queue;
  }

  // ── Os gestos da pessoa ───────────────────────────────────────────────────

  private remember(target: EventTarget | null): void {
    const id = fieldId(target);
    if (id === null || !this.screen || !isTextElement(target) || this.typing.has(id)) return;
    this.before = this.screen.snapshot(id);
  }

  private typed(target: EventTarget | null): void {
    const id = fieldId(target);
    if (id === null || !this.screen || this.screen.writing) return;
    this.screen.dropOldFormats();
    if (!isTextElement(target)) return;
    const first = this.typing.size === 0;
    this.typing.add(id);
    // O motor leva um instante para carregar: começa já, para o total não esperar por ele.
    if (first) void this.prepare(id);
  }

  private changed(target: EventTarget | null): void {
    const id = fieldId(target);
    if (id === null || !this.screen || this.screen.writing) return;
    // O que já foi levado, ao salvar sem sair do campo, não vai de novo.
    if (!isTextElement(target)) this.enqueue({ id, text: null, before: null });
    else if (this.typing.has(id)) this.commit(id);
  }

  private commit(id: string): void {
    this.typing.delete(id);
    if (!this.screen) return;
    const before = this.before?.id === id ? this.before : null;
    this.enqueue({ id, text: this.screen.text(id), before });
  }

  /** O botão de limpar do formulário muda os campos sem avisar um por um. */
  private clicked(target: EventTarget | null): void {
    if (!(target instanceof Element) || !target.closest(".pushButton")) return;
    this.screen?.dropOldFormats();
    this.enqueue(null);
  }

  private enqueue(change: Change | null): void {
    const queue = (this.queue ?? Promise.resolve())
      .then(() => this.recalculate(change))
      .catch((error: unknown) => {
        void logError(`could not calculate the form: ${String(error)}`);
      })
      .finally(() => {
        if (this.queue === queue) this.queue = null;
      });
    this.queue = queue;
  }

  // ── As contas ─────────────────────────────────────────────────────────────

  /** Os campos e os cálculos do documento; `null` quando ele não tem formulário. */
  private plan(): Promise<FormPlan | null> {
    this.planned ??= this.readPlan();
    return this.planned;
  }

  private async readPlan(): Promise<FormPlan | null> {
    const { pdf } = this;
    if (!pdf) return null;
    const [objects, order, scripts] = await Promise.all([
      pdf.getFieldObjects(),
      pdf.getCalculationOrderIds(),
      pdf.getJSActions(),
    ]);
    if (!objects) return null;
    return formPlan(objects as Map<string, FieldObject[]>, order, scripts, pdf.numPages);
  }

  private async prepare(id: string): Promise<void> {
    try {
      const plan = await this.plan();
      const field = plan?.byId.get(id);
      if (plan && field && hasEffect(plan, field) && (await this.problem()) === null) {
        this.startEngine(plan);
      }
    } catch {
      // A mesma falha aparece, e é registrada, quando a pessoa sai do campo.
    }
  }

  /** Por que os cálculos não rodam agora; `null` quando rodam. */
  private async problem(): Promise<CalculationProblem | null> {
    if (this.stopped) return "stopped";
    if (!this.host.enabled()) return "off";
    const signed = await this.host.signed();
    return signed === "unsigned" ? null : signed;
  }

  /** `change` é o campo que mudou; `null`, vários de uma vez. */
  private async recalculate(change: Change | null): Promise<void> {
    const plan = await this.plan();
    const field = change && plan?.byId.get(change.id);
    if (!plan || (field ? !hasEffect(plan, field) : !plan.calculates)) return;
    const problem = await this.problem();
    if (this.lifetime.signal.aborted) return;
    if (problem === null) this.notice.settle("off");
    const doubt = problem ?? (plan.skipsSome ? "partial" : null);
    if (plan.calculates && doubt !== null) this.notice.show(doubt);
    if (problem !== null) return;
    if (change && field) await this.commitField(plan, field, change);
    else await this.refresh(plan);
  }

  /** Refaz as contas com o que está na tela. */
  private async refresh(plan: FormPlan): Promise<void> {
    this.apply(plan, await this.run(plan, [], null), null);
  }

  private async commitField(plan: FormPlan, field: FormField, change: Change): Promise<void> {
    const { screen } = this;
    if (!screen) return;
    const { id, text, before } = change;
    const value = text === null ? screen.value(plan, field) : engineText(plan, field, text);
    const sent = field.kind === "button" ? value !== OFF : value;
    const source = { field, value };
    const result = await this.run(plan, changeEvents(field, id, sent), source);
    const own = result?.updates.findLast((update) => plan.byId.get(update.id) === field);
    if (own?.cleared === true && own.value === "" && value !== "" && !this.isTyping(field)) {
      if (before) {
        screen.restore(field, before);
        this.host.undone();
      }
      const back = before ? " O valor anterior voltou." : "";
      toast("warning", `${refusal(field, String(value))}${back}`);
      // O motor ficou com o campo vazio: as contas são com o valor que voltou.
      await this.refresh(plan);
      return;
    }
    this.apply(plan, result, source);
  }

  private startEngine(plan: FormPlan): FormEngine {
    if (this.engine) return this.engine;
    this.known.clear();
    for (const { name, fileValue } of plan.fields) this.known.set(name, fileValue);
    this.engine = new FormEngine(plan.start);
    // O que o código faz nos campos ao começar não vai para a tela: ninguém pediu.
    void this.engine.started.then((opened) => this.learn(plan, opened)).catch(() => undefined);
    return this.engine;
  }

  /** Acerta o motor com a tela e lhe conta `events`; `null` se nada mudou ou ele parou. */
  private async run(
    plan: FormPlan,
    events: EngineStep["events"],
    source: Source | null,
  ): Promise<EngineResult | null> {
    try {
      const engine = this.startEngine(plan);
      const opened = await engine.started;
      // As contas usam o que o código do documento prepara ao carregar.
      if (opened.failed && plan.calculates) this.notice.show("partial");
      const step = { sync: this.outdated(plan, source?.field), events };
      if (step.events.length === 0 && step.sync.length === 0) return null;
      const result = await engine.run(step);
      for (const [name, value] of step.sync) this.known.set(name, value ?? OFF);
      if (source) this.known.set(source.field.name, source.value);
      this.learn(plan, result);
      return result;
    } catch (error) {
      if (this.lifetime.signal.aborted) return null;
      this.stopped = true;
      this.engine?.stop();
      this.engine = null;
      this.notice.show("stopped");
      void logError(`form calculations stopped: ${String(error)}`);
      return null;
    }
  }

  private learn(plan: FormPlan, { updates }: EngineResult): void {
    for (const update of updates) {
      const field = plan.byId.get(update.id);
      if (field) this.known.set(field.name, engineValue(update));
    }
  }

  /** O que a tela tem e o motor não sabe, menos o campo que mudou, que ele ainda vai conferir. */
  private outdated(plan: FormPlan, source: FormField | undefined): EngineStep["sync"] {
    return plan.fields.flatMap((field) => {
      if (field === source || this.isTyping(field) || !this.screen) return [];
      const value = this.screen.value(plan, field);
      if (sameValue(this.known.get(field.name), value)) return [];
      return [[field.name, field.kind === "button" && value === OFF ? null : value]];
    });
  }

  private isTyping(field: FormField): boolean {
    return field.widgets.some(({ id }) => this.typing.has(id));
  }

  // ── A resposta ────────────────────────────────────────────────────────────

  private apply(plan: FormPlan, result: EngineResult | null, source: Source | null): void {
    const { screen } = this;
    if (!result || !screen || this.lifetime.signal.aborted) return;
    let whole = !result.failed;
    const last = new Map<FormField, FieldUpdate>();
    for (const update of result.updates) {
      const field = plan.byId.get(update.id);
      if (field) last.set(field, update);
    }
    for (const [field, update] of last) {
      if (!this.isTyping(field) && !this.place(plan, field, update, source)) whole = false;
    }
    // O que a conta deixou no campo em que a pessoa está é o que uma recusa traz de volta.
    const { before } = this;
    if (before && !this.typing.has(before.id)) this.before = screen.snapshot(before.id);
    if (!whole) this.notice.show("partial");
  }

  /**
   * Leva à tela a resposta para um campo; `false` se ela não coube nele. O motor fica então com o
   * valor dele, e a próxima conta o acerta com o da tela.
   */
  private place(
    plan: FormPlan,
    field: FormField,
    update: FieldUpdate,
    source: Source | null,
  ): boolean {
    const { screen } = this;
    if (!screen) return true;
    // Sem formato, o que a pessoa escreveu fica como ela escreveu.
    const asWritten =
      field === source?.field &&
      update.formattedValue === null &&
      sameValue(source.value, engineValue(update));
    const fits =
      asWritten || screen.shows(plan, field, update) || screen.write(plan, field, update);
    if (fits) this.known.set(field.name, screen.value(plan, field));
    return fits;
  }
}
