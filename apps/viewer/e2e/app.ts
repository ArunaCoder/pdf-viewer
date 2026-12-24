// A bancada dos testes de interface: o webview de verdade, compilado, no Chromium, com a
// CSP de produção e o lado Rust simulado. Os tipos do simulado são os da fronteira
// (`src/ipc.ts`), e é o `tsc` que acusa quando os dois se afastam.

import { test as base, expect, type Page } from "@playwright/test";

import type {
  AttachmentListing,
  DocumentInfo,
  RecentEntry,
  RecentState,
  Session,
} from "../src/ipc";

export { expect };

/** Um documento que o Rust simulado entrega. */
export interface FakeDocument {
  name: string;
  bytes: Buffer;
  listing?: AttachmentListing;
  /** Ainda não abriu quando a página sobe; chega com `deliver`. */
  later?: boolean;
}

/** Um recente que o Rust simulado lista; sem `state`, o arquivo está no lugar. */
export interface FakeRecent {
  name: string;
  folder: string;
  state?: RecentState;
}

export interface LaunchOptions {
  documents?: FakeDocument[];
  recent?: FakeRecent[];
  /** Respostas fixas por comando, que vencem as da bancada. */
  responses?: Record<string, unknown>;
  /** Comandos que falham, com o código do erro. */
  failures?: Record<string, string>;
}

export interface IpcCall {
  command: string;
  args: Record<string, unknown>;
}

interface MockSetup {
  session: Session;
  listings: Record<number, AttachmentListing>;
  recent: Array<RecentEntry & { state: RecentState }>;
  responses: Record<string, unknown>;
  failures: Record<string, string>;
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
  let recent = setup.recent;
  window.ipcCalls = [];
  window.emitFromRust = (event, payload) => {
    for (const id of listeners.get(event) ?? []) callbacks.get(id)?.({ event, id, payload });
  };
  const handlers: Record<string, (args: Record<string, unknown>) => unknown> = {
    // A página recarregada instala este simulado de novo, e os documentos continuam nele,
    // como continuam no Rust.
    start_session: () => setup.session,
    recent_documents: () => recent.map(({ id, name, folder }) => ({ id, name, folder })),
    recent_state: ({ recentId }) => recent.find(({ id }) => id === recentId)?.state ?? "available",
    open_recent: ({ recentId }) => {
      const state = recent.find(({ id }) => id === recentId)?.state;
      const code = state === "unreachable" ? "location_unavailable" : "file_not_found";
      throw { code, message: "simulated failure" };
    },
    remove_recent: ({ recentId }) => {
      recent = recent.filter(({ id }) => id !== recentId);
      return null;
    },
    clear_recent: () => {
      recent = [];
      return null;
    },
    document_bytes: async ({ documentId }) => {
      const response = await fetch(`/__document/${String(documentId)}`);
      return response.arrayBuffer();
    },
    list_attachments: ({ documentId }) =>
      setup.listings[Number(documentId)] ?? { attachments: [], unreadable: [] },
    attachment_bytes: () => new TextEncoder().encode("<nota/>").buffer,
    verify_attachment: () => ({ status: "not_declared" }),
    save_document_copy: () => ({ path: "C:\\Documentos\\copia.pdf" }),
    save_attachment: () => ({ path: "C:\\Documentos\\anexo.xml" }),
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
  const invoke = async (command: string, args: Record<string, unknown> = {}): Promise<unknown> => {
    window.ipcCalls.push({ command, args });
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

/** O app aberto, com os atalhos que os cenários repetem. */
export class ViewerApp {
  /** Erros do webview durante o teste; todo cenário termina conferindo que não houve. */
  readonly errors: string[] = [];
  /** Os documentos do cenário, abertos ou por chegar. */
  private infos: DocumentInfo[] = [];

  constructor(readonly page: Page) {
    page.on("pageerror", (error) => this.errors.push(error.message));
  }

  async launch({
    documents = [],
    recent = [],
    responses = {},
    failures = {},
  }: LaunchOptions = {}): Promise<void> {
    this.infos = documents.map(({ name, bytes }, index) => ({
      id: index + 1,
      name,
      size: bytes.length,
      path: `C:\\Documentos\\${name}`,
      parentId: null,
    }));
    const opened = this.infos.filter((_, index) => !documents[index]?.later);
    const listings = Object.fromEntries(
      documents.flatMap(({ listing }, index) => (listing ? [[index + 1, listing]] : [])),
    );
    await this.page.route("**/__document/*", async (route) => {
      const id = Number(new URL(route.request().url()).pathname.split("/").pop());
      const found = documents[id - 1];
      await route.fulfill(
        found ? { body: found.bytes, contentType: "application/pdf" } : { status: 404 },
      );
    });
    await this.page.addInitScript(installFakeRust, {
      session: { documents: opened, failed: [], opening: [] },
      listings,
      recent: recent.map(({ name, folder, state = "available" }, index) => ({
        id: index + 1,
        name,
        folder,
        state,
      })),
      responses,
      failures,
    });
    await this.page.goto("/");
    if (opened.length > 0) await this.waitForPage();
  }

  /** O Rust entrega o documento `name`, como na segunda instância e no arrastar. */
  async deliver(name: string, { background = false } = {}): Promise<void> {
    const opened = this.infos.filter((info) => info.name === name);
    await this.emit("documents-opened", { opened, failed: [], background });
  }

  /** O Rust emite um evento ao webview — só depois de ele dizer que está ouvindo. */
  async emit(event: string, payload: unknown): Promise<void> {
    await this.page.waitForFunction(() =>
      window.ipcCalls.some(({ command }) => command === "start_session"),
    );
    await this.page.evaluate(({ event, payload }) => window.emitFromRust(event, payload), {
      event,
      payload,
    });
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
