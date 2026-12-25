// O que roda dentro do worker dos cálculos (`form-engine.worker.ts`), separado dele para os
// testes o usarem com o interpretador de verdade.
//
// O código do PDF corre num interpretador à parte, em WebAssembly, que não enxerga nada do
// navegador. O que ele pede para fora passa pelo `window` que se monta aqui: valor de campo é
// recolhido, e todo o resto — alerta, pergunta, endereço, temporizador, impressão, foco, cor,
// campo escondido — não acontece.

/** O que um documento manda ao interpretador, uma vez. */
export interface EngineStart {
  /** Os campos, como o `getFieldObjects` do pdf.js os dá. */
  objects: Map<string, object[]>;
  calculationOrder: string[] | null;
  /** O código do documento, que os campos usam: função por função, na ordem do arquivo. */
  scripts: Map<string, string[]>;
  pages: number;
}

export type FieldValue = string | string[] | number | null;

/** Um acontecimento num campo, na forma que o pdf.js espera. */
export interface FieldEvent {
  id: string;
  name: "Keystroke" | "Action";
  value: string | string[] | boolean;
  willCommit?: boolean;
  change?: string | string[];
  changeEx?: string | string[] | null;
}

export interface EngineStep {
  /** Os campos que mudaram na tela sem o interpretador saber, pelo nome; `null` desmarca. */
  sync: Array<[name: string, value: string | string[] | null]>;
  /** Vazio só acerta os valores e refaz as contas. */
  events: FieldEvent[];
}

export interface FieldUpdate {
  id: string;
  value: FieldValue;
  /** O texto a mostrar; `null` quando o campo não tem formato. */
  formattedValue: string | null;
  /** O pdf.js esvaziou o campo: ou o valor foi recusado, ou o código limpou o formulário. */
  cleared: boolean;
}

export interface EngineResult {
  updates: FieldUpdate[];
  /** Algum código do documento terminou em erro, ou pediu a uma lista o que ela não aceita. */
  failed: boolean;
}

/** O pdf.js, no que se usa dele aqui. */
interface Sandbox {
  create(data: object): void;
  dispatchEvent(event: object): void;
}

export interface SandboxModule {
  QuickJSSandbox(wasmUrl: string): Promise<Sandbox>;
}

/** O motor morreu: a memória dele acabou ou se corrompeu, e nada mais do que diga vale. */
export class EngineCrash extends Error {
  override readonly name = "EngineCrash";
}

/** O maior texto que um campo recebe do código do documento, e o de todos juntos. */
const MAX_VALUE = 32_768;
const MAX_TOTAL = 4_000_000;
/** O que cada aviso pesa além do texto: sem isso, um milhão de avisos vazios passaria. */
const UPDATE_SIZE = 64;

const SYNC = "ViewerSync";
const CALCULATE = "ViewerCalculate";

/** Os nossos passos, na única forma em que o pdf.js aceita código: como ação do documento. */
const STEPS: Array<[string, string[]]> = [
  [
    SYNC,
    [
      `if (event.name === "${SYNC}") {
        for (const [name, value] of event.value) {
          const field = this.getField(name);
          if (field) field.value = value;
        }
      }`,
    ],
  ],
  [CALCULATE, [`if (event.name === "${CALCULATE}") this.calculateNow();`]],
];

interface Detail {
  id?: unknown;
  value?: unknown;
  formattedValue?: unknown;
  selRange?: unknown;
  command?: unknown;
}

export class FormEngineCore {
  private updates: FieldUpdate[] = [];
  private size = 0;
  private failed = false;
  private crash: unknown = null;

  private constructor() {}

  /** Liga o interpretador e roda o código do documento, sem o que ele faz ao abrir. */
  static async start(module: SandboxModule, wasmUrl: string, start: EngineStart) {
    const engine = new FormEngineCore();
    Object.assign(globalThis, { window: engine.window() });
    const sandbox = await module.QuickJSSandbox(wasmUrl);
    sandbox.create({
      objects: start.objects,
      calculationOrder: start.calculationOrder,
      appInfo: { platform: "Win32", language: "pt-BR" },
      docInfo: { numPages: start.pages, actions: new Map([...start.scripts, ...STEPS]) },
    });
    const opened = engine.dispatch(sandbox, [{ id: "doc", name: "Open" }]);
    return { opened, run: (step: EngineStep) => engine.run(sandbox, step) };
  }

  private run(sandbox: Sandbox, { sync, events }: EngineStep): EngineResult {
    const synced =
      sync.length === 0 || !this.dispatch(sandbox, [{ id: "doc", name: SYNC, value: sync }]).failed;
    const { updates, failed } = this.dispatch(
      sandbox,
      events.length > 0 ? events : [{ id: "doc", name: CALCULATE }],
    );
    return { updates, failed: failed || !synced };
  }

  private dispatch(sandbox: Sandbox, events: object[]): EngineResult {
    this.updates = [];
    this.size = 0;
    this.failed = false;
    for (const event of events) {
      sandbox.dispatchEvent(event);
      if (this.crash !== null) throw new EngineCrash(String(this.crash));
    }
    return { updates: this.updates, failed: this.failed };
  }

  private window(): object {
    return {
      JSON,
      URL,
      console: {
        error: (error: unknown) => {
          this.crash = error;
        },
      },
      alert: () => undefined,
      confirm: () => false,
      prompt: () => null,
      setTimeout: () => 0,
      clearTimeout: () => undefined,
      setInterval: () => 0,
      clearInterval: () => undefined,
      CustomEvent: class {
        readonly detail: Detail;
        constructor(_: string, { detail }: { detail: Detail }) {
          this.detail = detail;
        }
      },
      dispatchEvent: ({ detail }: { detail: Detail }) => this.receive(detail),
    };
  }

  private receive(detail: Detail): void {
    if (detail.command === "error") this.failed = true;
    if (typeof detail.id !== "string" || !Object.hasOwn(detail, "value")) return;
    const value = fieldValue(detail.value);
    const formattedValue =
      typeof detail.formattedValue === "string" ? limited(detail.formattedValue) : null;
    this.size += UPDATE_SIZE + JSON.stringify(value).length + (formattedValue?.length ?? 0);
    if (this.size > MAX_TOTAL) throw new Error("the document writes too much");
    this.updates.push({ id: detail.id, value, formattedValue, cleared: "selRange" in detail });
  }
}

function limited(text: string): string {
  return text.slice(0, MAX_VALUE);
}

/** O valor que o código deu ao campo, só nas formas que um campo tem. */
function fieldValue(value: unknown): FieldValue {
  if (typeof value === "string") return limited(value);
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.slice(0, 1000).map((item) => limited(String(item)));
  return null;
}
