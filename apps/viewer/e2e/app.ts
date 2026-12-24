// A bancada dos testes de interface: o webview de verdade, compilado, no Chromium, com a
// CSP de produção e o lado Rust simulado. Os tipos do simulado são os da fronteira
// (`src/ipc.ts`), e é o `tsc` que acusa quando os dois se afastam.

import { test as base, expect, type Page } from "@playwright/test";

import type {
  Attachment,
  AttachmentListing,
  DocumentInfo,
  OpenOutcome,
  RecentEntry,
  Signature,
} from "../src/ipc";

export { expect };

/** Um documento que o Rust simulado entrega. */
export interface FakeDocument {
  name: string;
  bytes: Buffer;
  listing?: AttachmentListing;
  signatures?: Signature[];
  /** Documento que veio de um anexo, sem arquivo próprio em disco. */
  fromAttachment?: boolean;
}

export interface LaunchOptions {
  documents?: FakeDocument[];
  recent?: RecentEntry[];
  /** Respostas fixas por comando, que vencem as da bancada. */
  responses?: Record<string, unknown>;
  /** Comandos que falham, com o código do erro. */
  failures?: Record<string, string>;
  /** Comandos que demoram, em milissegundos. */
  delays?: Record<string, number>;
  /** Se espera a primeira página; não, quando o cenário é o que vem antes dela. */
  waitForPage?: boolean;
}

export interface IpcCall {
  command: string;
  args: Record<string, unknown>;
  /** Os cabeçalhos e o corpo (em base64) da chamada que leva bytes em vez de argumentos. */
  headers?: Record<string, string>;
  body?: string;
}

interface MockSetup {
  outcome: OpenOutcome;
  listings: Record<number, AttachmentListing>;
  signatures: Record<number, Signature[]>;
  emptyListing: AttachmentListing;
  recent: RecentEntry[];
  responses: Record<string, unknown>;
  failures: Record<string, string>;
  delays: Record<string, number>;
}

declare global {
  interface Window {
    /** Só existe nos testes: o que o webview pediu ao Rust, na ordem. */
    ipcCalls: IpcCall[];
    /** Só existe nos testes: entrega um evento do Rust ao webview. */
    emitFromRust: (event: string, payload: unknown) => void;
  }
}

/** Roda dentro da página, antes do app: por isso não usa nada de fora de si. */
function installFakeRust(setup: MockSetup): void {
  type Callback = (message: unknown) => void;
  const callbacks = new Map<number, Callback>();
  const listeners = new Map<string, number[]>();
  let nextCallback = 1;
  let fullscreen = false;
  let pending = setup.outcome;
  window.ipcCalls = [];
  window.emitFromRust = (event, payload) => {
    for (const id of listeners.get(event) ?? []) callbacks.get(id)?.({ event, id, payload });
  };
  const handlers: Record<string, (args: Record<string, unknown>) => unknown> = {
    take_pending_documents: () => {
      const outcome = pending;
      pending = { opened: [], failed: [] };
      return outcome;
    },
    pick_documents: () => ({ opened: [], failed: [] }),
    recent_documents: () => setup.recent,
    document_bytes: async ({ documentId }) => {
      const response = await fetch(`/__document/${String(documentId)}`);
      return response.arrayBuffer();
    },
    list_attachments: ({ documentId }) => setup.listings[Number(documentId)] ?? setup.emptyListing,
    attachment_bytes: () => new TextEncoder().encode("<nota/>").buffer,
    verify_attachment: () => ({ status: "not_declared" }),
    save_document_copy: () => ({ path: "C:\\Documentos\\copia.pdf" }),
    save_document: () => ({ path: "C:\\Documentos\\original.pdf" }),
    save_edited_copy: () => ({ path: "C:\\Documentos\\copia.pdf" }),
    list_signatures: ({ documentId }) => setup.signatures[Number(documentId)] ?? [],
    save_attachment: () => ({
      path: "C:\\Documentos\\anexo.xml",
      marked: true,
      integrity: { status: "not_declared" },
    }),
    open_attachment_externally: () => ({ status: "not_declared" }),
    "plugin:event|listen": ({ event, handler }) => {
      const name = String(event);
      listeners.set(name, [...(listeners.get(name) ?? []), Number(handler)]);
      return handler;
    },
    "plugin:window|is_fullscreen": () => fullscreen,
    "plugin:window|set_fullscreen": ({ value }) => {
      fullscreen = value === true;
      return null;
    },
  };
  const base64 = (bytes: Uint8Array): string => {
    let text = "";
    for (const byte of bytes) text += String.fromCharCode(byte);
    return btoa(text);
  };
  const invoke = async (
    command: string,
    payload: Record<string, unknown> | Uint8Array = {},
    options: { headers?: Record<string, string> } = {},
  ): Promise<unknown> => {
    const binary = payload instanceof Uint8Array;
    const args = binary ? {} : payload;
    window.ipcCalls.push({
      command,
      args,
      ...(binary ? { headers: options.headers ?? {}, body: base64(payload) } : {}),
    });
    const delay = setup.delays[command];
    if (delay !== undefined) await new Promise((resolve) => setTimeout(resolve, delay));
    const code = setup.failures[command];
    if (code !== undefined) throw { code, message: "simulated failure" };
    if (command in setup.responses) return setup.responses[command];
    return handlers[command]?.(args) ?? null;
  };
  Object.assign(window, {
    __TAURI_INTERNALS__: {
      metadata: {
        currentWindow: { label: "main" },
        currentWebview: { windowLabel: "main", label: "main" },
      },
      transformCallback: (callback: Callback) => {
        const id = nextCallback;
        nextCallback += 1;
        callbacks.set(id, callback);
        return id;
      },
      unregisterCallback: (id: number) => callbacks.delete(id),
      convertFileSrc: (path: string) => path,
      invoke,
    },
    __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => undefined },
  });
}

/** Um anexo da lista que o Rust simulado devolve; cada cenário diz só o que lhe importa. */
export function attachment(fields: Partial<Attachment> = {}): Attachment {
  return {
    id: 1,
    name: "nota.xml",
    fileName: fields.name ?? "nota.xml",
    description: null,
    mimeType: "text/xml",
    declaredSize: 2048,
    created: null,
    modified: null,
    hasChecksum: false,
    relationship: null,
    origin: { kind: "document" },
    folder: [],
    kind: "text",
    imageType: null,
    open: { verdict: "free" },
    ...fields,
  };
}

/** A lista de anexos de um PDF comum, lida inteira. */
export function listing(fields: Partial<AttachmentListing> = {}): AttachmentListing {
  return {
    attachments: [],
    unreadable: [],
    incomplete: false,
    portfolio: false,
    openPanel: false,
    initialId: null,
    ...fields,
  };
}

/** O app aberto, com os atalhos que os cenários repetem. */
export class ViewerApp {
  /** Erros do webview durante o teste; todo cenário termina conferindo que não houve. */
  readonly errors: string[] = [];

  constructor(readonly page: Page) {
    page.on("pageerror", (error) => this.errors.push(error.message));
  }

  async launch({
    documents = [],
    recent = [],
    responses = {},
    failures = {},
    delays = {},
    waitForPage = documents.length > 0,
  }: LaunchOptions = {}): Promise<void> {
    const opened: DocumentInfo[] = documents.map(({ name, bytes, fromAttachment }, index) => ({
      id: index + 1,
      name,
      size: bytes.length,
      path: fromAttachment ? null : `C:\\Documentos\\${name}`,
      parentId: fromAttachment ? 0 : null,
    }));
    const listings = Object.fromEntries(
      documents.flatMap(({ listing: found }, index) => (found ? [[index + 1, found]] : [])),
    );
    const signatures = Object.fromEntries(
      documents.map(({ signatures: found }, index) => [index + 1, found ?? []]),
    );
    await this.page.route("**/__document/*", async (route) => {
      const id = Number(new URL(route.request().url()).pathname.split("/").pop());
      const found = documents[id - 1];
      await route.fulfill(
        found ? { body: found.bytes, contentType: "application/pdf" } : { status: 404 },
      );
    });
    await this.page.addInitScript(installFakeRust, {
      outcome: { opened, failed: [] },
      listings,
      signatures,
      emptyListing: listing(),
      recent,
      responses,
      failures,
      delays,
    });
    await this.page.goto("/");
    if (waitForPage) await this.waitForPage();
  }

  /** A área do documento da aba ativa. */
  get workspace() {
    return this.page.locator(".workspace.active");
  }

  /** Espera a primeira página da aba ativa ter sido desenhada. */
  async waitForPage(): Promise<void> {
    await expect(this.workspace.locator(".page canvas").first()).toBeVisible();
  }

  tab(name: string) {
    return this.page.locator(".tab", { hasText: name });
  }

  /** Os comandos que o webview pediu ao Rust, filtrados pelo nome. */
  async calls(command: string): Promise<IpcCall[]> {
    const calls = await this.page.evaluate(() => window.ipcCalls);
    return calls.filter((call) => call.command === command);
  }
}

export const test = base.extend<{ app: ViewerApp }>({
  app: async ({ page }, use) => {
    const app = new ViewerApp(page);
    await use(app);
    expect(app.errors, "o webview não pode lançar erro sem tratar").toEqual([]);
  },
});
