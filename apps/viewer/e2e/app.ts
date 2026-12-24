// A bancada dos testes de interface: o webview de verdade, compilado, no Chromium, com a
// CSP de produção e o lado Rust simulado. Os tipos do simulado são os da fronteira
// (`src/ipc.ts`), e é o `tsc` que acusa quando os dois se afastam.

import { test as base, expect, type Page } from "@playwright/test";

import type {
  Attachment,
  AttachmentListing,
  Bookmark,
  ChosenFile,
  DocumentInfo,
  DocumentPreview,
  ReadingView,
  RecentEntry,
  RecentState,
  Session,
  Signature,
} from "../src/ipc";
import type { Settings, SettingsChange } from "../src/settings";
import { DEFAULT_SETTINGS } from "../src/settings-defaults.generated";

export { expect };

/** Um documento que o Rust simulado entrega. */
export interface FakeDocument {
  name: string;
  bytes: Buffer;
  listing?: AttachmentListing;
  signatures?: Signature[];
  /** Os marcadores que a pessoa já tinha feito nele. */
  bookmarks?: Bookmark[];
  /** Documento que veio de um anexo, sem arquivo próprio em disco. */
  fromAttachment?: boolean;
  /** Ainda não abriu quando a página sobe; chega com `deliver`. */
  later?: boolean;
  /** Aba da última vez, que o Rust ainda não leu do disco. */
  waiting?: boolean;
  /** Como ele foi deixado da última vez. */
  view?: ReadingView;
}

/** O que há dentro de um anexo, e como o Rust simulado o entrega. */
export interface FakeContent {
  /** O arquivo, quando é PDF ou texto. */
  bytes?: Buffer;
  /** O `.docx` ou `.odt`, já lido. */
  document?: DocumentPreview;
  /** O código do erro com que a leitura para a busca falha. */
  failure?: string;
  /** Quanto a leitura para a busca demora, em milissegundos. */
  delay?: number;
  /** Só uma parte dele foi recuperada de dentro do PDF. */
  damaged?: boolean;
}

/** Um recente que o Rust simulado lista; sem `state`, o arquivo está no lugar. */
export interface FakeRecent {
  name: string;
  folder: string;
  state?: RecentState;
  /** Quantos marcadores a pessoa fez nele. */
  bookmarks?: number;
}

export interface LaunchOptions {
  documents?: FakeDocument[];
  /** O conteúdo dos anexos, pelo id de cada um. */
  contents?: Record<number, FakeContent>;
  recent?: FakeRecent[];
  /** Os PDFs que a pessoa escolhe, de uma vez, no seletor de juntar. */
  toJoin?: Array<{ name: string; bytes: Buffer }>;
  /** As preferências guardadas; as outras ficam no padrão. */
  settings?: SettingsChange;
  /** A imagem que a pessoa escolhe no seletor; sem ela, a pessoa desiste. */
  image?: Buffer;
  /** A aba da última vez que estava à frente, pelo nome do documento. */
  front?: string;
  /** A última sessão não terminou bem: os documentos `waiting` ficam para oferecer. */
  interrupted?: boolean;
  /** O app tem como se atualizar; a versão nova vem em `responses`. */
  updates?: boolean;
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
  session: Omit<Session, "settings">;
  /** Os documentos de uma sessão que não terminou bem. */
  offered: DocumentInfo[];
  settings: Settings;
  settingsChange: SettingsChange;
  listings: Record<number, AttachmentListing>;
  signatures: Record<number, Signature[]>;
  emptyListing: AttachmentListing;
  /** Os bytes vêm de `/__content/<id>`; aqui fica o resto. */
  contents: Record<number, Omit<FakeContent, "bytes"> & { size: number }>;
  bookmarks: Record<number, Bookmark[]>;
  /** Os documentos que vieram de um arquivo, e não de um anexo. */
  files: number[];
  recent: Array<RecentEntry & { state: RecentState; bookmarks: number }>;
  toJoin: ChosenFile[];
  responses: Record<string, unknown>;
  failures: Record<string, string>;
  delays: Record<string, number>;
}

declare global {
  interface Window {
    /** Só existe nos testes: o que o webview pediu ao Rust, na ordem. */
    ipcCalls: IpcCall[];
    /** Só existe nos testes: o que a CSP recusou. */
    cspViolations: string[];
    /** Só existe nos testes: entrega um evento do Rust ao webview. */
    emitFromRust: (event: string, payload: unknown) => void;
    /** Só existe nos testes: o comando que falhava passa a responder. */
    recoverRust: (command: string) => void;
  }
}

/** Roda dentro da página, antes do app: por isso não usa nada de fora de si. */
function installFakeRust(setup: MockSetup): void {
  // Como o Tauri faz com o `freezePrototype` do `tauri.conf.json`.
  Object.freeze(Object.prototype);
  window.cspViolations = [];
  document.addEventListener("securitypolicyviolation", (event) => {
    window.cspViolations.push(`${event.effectiveDirective}: ${event.blockedURI}`);
  });
  type Callback = (message: unknown) => void;
  const callbacks = new Map<number, Callback>();
  const listeners = new Map<string, number[]>();
  let nextCallback = 1;
  let fullscreen = false;
  let recent = setup.recent;
  let settings = setup.settings;
  const updateSettings = (changes: SettingsChange): void => {
    for (const [group, change] of Object.entries(changes)) {
      settings = { ...settings, [group]: { ...settings[group as keyof Settings], ...change } };
    }
  };
  updateSettings(setup.settingsChange);
  window.startupSettings = settings;
  window.ipcCalls = [];
  window.emitFromRust = (event, payload) => {
    for (const id of listeners.get(event) ?? []) callbacks.get(id)?.({ event, id, payload });
  };
  // A página recarregada instala este simulado de novo; o que o Rust já sabia fica guardado
  // com a janela.
  const kept = JSON.parse(sessionStorage.getItem("fake-rust") ?? "{}") as {
    tabs?: Session["tabs"];
    views?: Record<string, ReadingView>;
  };
  const keep = (): void => sessionStorage.setItem("fake-rust", JSON.stringify(kept));
  window.recoverRust = (command) => {
    delete setup.failures[command];
  };
  /** Os documentos abertos quando se apagou o histórico: só voltam a ser lembrados reabertos. */
  const forgotten = new Set<number>();
  const forget = (): void => {
    recent = [];
    setup.bookmarks = {};
    for (const { id } of [...setup.session.documents, ...setup.offered]) forgotten.add(id);
  };
  const remembers = (id: number): boolean =>
    settings.privacy.rememberDocuments && !forgotten.has(id) && setup.files.includes(id);
  const contentBytes = async (id: unknown): Promise<ArrayBuffer> =>
    (await fetch(`/__content/${String(id)}`)).arrayBuffer();
  /** O anexo como a busca o lê: no tempo dele, e com a falha dele. */
  const readForSearch = async (id: unknown) => {
    const content = setup.contents[Number(id)];
    if (content?.delay !== undefined) {
      const { delay } = content;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
    if (content?.failure) throw { code: content.failure, message: "simulated failure" };
    return content;
  };
  const handlers: Record<string, (args: Record<string, unknown>) => unknown> = {
    start_session: () => ({
      ...setup.session,
      documents: setup.session.documents.map((info) => ({
        ...info,
        view: kept.views?.[info.id] ?? info.view,
      })),
      tabs: kept.tabs ?? setup.session.tabs,
      settings,
    }),
    set_tabs: ({ tabs }) => {
      kept.tabs = tabs as Session["tabs"];
      keep();
      return null;
    },
    remember_view: ({ documentId, view }) => {
      kept.views = { ...kept.views, [String(documentId)]: view as ReadingView };
      keep();
      return null;
    },
    restore_tabs: ({ accepted }) =>
      accepted === true
        ? { documents: setup.offered, active: setup.offered.at(-1)?.id ?? null }
        : { documents: [], active: null },
    update_settings: ({ changes }) => {
      updateSettings(changes as SettingsChange);
      if (!settings.privacy.rememberDocuments) forget();
      return null;
    },
    open_default_apps: () => null,
    about: () => ({ version: "0.1.0", webview: "147.0.1", system: "Windows 11" }),
    recent_log: () => "[INFO] violeta-pdf 0.1.0\n[WARN] simulated",
    show_log_folder: () => null,
    check_update: () => null,
    tabs_after_update: () => ({
      returning: setup.session.documents.filter(({ path }) => path !== null).length,
      lost: setup.session.documents.filter(({ path }) => path === null).map(({ name }) => name),
    }),
    download_update: () => null,
    install_update: () => ({ state: "closed" }),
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
      forget();
      return null;
    },
    document_bytes: async ({ documentId }) => {
      const response = await fetch(`/__document/${String(documentId)}`);
      return response.arrayBuffer();
    },
    list_attachments: ({ documentId }) => setup.listings[Number(documentId)] ?? setup.emptyListing,
    attachment_bytes: async ({ attachmentId }) =>
      setup.contents[Number(attachmentId)]
        ? contentBytes(attachmentId)
        : new TextEncoder().encode("<nota/>").buffer,
    attachment_document_preview: ({ attachmentId }) =>
      setup.contents[Number(attachmentId)]?.document,
    searchable_bytes: async ({ attachmentId }) => {
      await readForSearch(attachmentId);
      return contentBytes(attachmentId);
    },
    searchable_document: async ({ attachmentId }) => (await readForSearch(attachmentId))?.document,
    verify_attachment: ({ attachmentId }) => ({
      status: setup.contents[Number(attachmentId)]?.damaged ? "damaged" : "not_declared",
    }),
    open_attachment_as_document: ({ documentId, attachmentId }) => ({
      id: 100 + Number(attachmentId),
      name:
        setup.listings[Number(documentId)]?.attachments.find(({ id }) => id === attachmentId)
          ?.name ?? "anexo.pdf",
      size: setup.contents[Number(attachmentId)]?.size ?? 0,
      path: null,
      parentId: documentId,
      view: null,
    }),
    list_bookmarks: ({ documentId }) => ({
      bookmarks: setup.bookmarks[Number(documentId)] ?? [],
      kept: remembers(Number(documentId)),
    }),
    set_bookmarks: ({ documentId, bookmarks }) => {
      if (!remembers(Number(documentId))) return false;
      setup.bookmarks[Number(documentId)] = bookmarks as Bookmark[];
      return true;
    },
    count_bookmarks: ({ recentId }) =>
      recent
        .filter(({ id }) => recentId === null || id === recentId)
        .reduce((sum, { bookmarks }) => sum + bookmarks, 0) +
      (recentId === null ? Object.values(setup.bookmarks).flat().length : 0),
    pick_image: async () => (await fetch("/__image")).arrayBuffer(),
    save_document_copy: () => ({ path: "C:\\Documentos\\copia.pdf", original: false }),
    save_document: () => ({ path: "C:\\Documentos\\original.pdf", original: true }),
    save_edited_copy: () => ({ path: "C:\\Documentos\\copia.pdf", original: false }),
    pick_files_to_join: () => setup.toJoin,
    chosen_file_bytes: async ({ fileId }) => {
      const response = await fetch(`/__chosen/${String(fileId)}`);
      if (!response.ok) throw { code: "file_not_found", message: "simulated failure" };
      return response.arrayBuffer();
    },
    save_new_file: () => ({ path: "C:\\Documentos\\novo.pdf", id: 90 }),
    close_window: () => ({ state: "closed" }),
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
    "plugin:event|unlisten": () => null,
    "plugin:log|log": () => null,
    "plugin:window|set_title": () => null,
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
    const handler = handlers[command];
    // O Tauri recusa à página o que a capability não concede (`capabilities/default.json`).
    if (!handler && command.startsWith("plugin:")) throw new Error(`${command} not allowed`);
    return handler?.(args) ?? null;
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
  /** Os documentos do cenário, abertos ou por chegar. */
  private infos: DocumentInfo[] = [];

  constructor(readonly page: Page) {
    page.on("pageerror", (error) => this.errors.push(error.message));
  }

  async launch({
    documents = [],
    contents = {},
    recent = [],
    toJoin = [],
    settings = {},
    front,
    interrupted = false,
    updates = false,
    responses = {},
    failures = {},
    delays = {},
    image = Buffer.alloc(0),
    waitForPage = documents.some(({ later, waiting }) => !later && !(interrupted && waiting)),
  }: LaunchOptions = {}): Promise<void> {
    this.infos = documents.map(({ name, bytes, fromAttachment, waiting, view }, index) => ({
      id: index + 1,
      name,
      size: waiting ? null : bytes.length,
      path: fromAttachment ? null : `C:\\Documentos\\${name}`,
      parentId: fromAttachment ? 0 : null,
      view: view ?? null,
    }));
    const offered = this.infos.filter((_, index) => interrupted && documents[index]?.waiting);
    const opened = this.infos.filter(
      (info, index) => !documents[index]?.later && !offered.includes(info),
    );
    const listings = Object.fromEntries(
      documents.flatMap(({ listing: found }, index) => (found ? [[index + 1, found]] : [])),
    );
    const signatures = Object.fromEntries(
      documents.map(({ signatures: found }, index) => [index + 1, found ?? []]),
    );
    const contentOf = (id: number) => {
      const bytes = contents[id]?.bytes;
      return bytes && { bytes };
    };
    // O anexo aberto em aba tem o id dele mais cem.
    await this.serve("__document", (id) => documents[id - 1] ?? contentOf(id - 100));
    await this.serve("__content", contentOf);
    await this.serve("__chosen", (id) => toJoin[id]);
    await this.page.route("**/__image", (route) => route.fulfill({ body: image }));
    await this.page.addInitScript(installFakeRust, {
      session: {
        documents: opened,
        failed: [],
        opening: [],
        tabs: { order: [], active: this.infos.find(({ name }) => name === front)?.id ?? null },
        interrupted: offered.length,
        updates,
      },
      offered,
      settings: DEFAULT_SETTINGS,
      settingsChange: settings,
      listings,
      signatures,
      emptyListing: listing(),
      contents: Object.fromEntries(
        Object.entries(contents).map(([id, { bytes, ...rest }]) => [
          id,
          { ...rest, size: bytes?.length ?? 0 },
        ]),
      ),
      files: this.infos.filter(({ path }) => path !== null).map(({ id }) => id),
      bookmarks: Object.fromEntries(
        documents.map(({ bookmarks: found }, index) => [index + 1, found ?? []]),
      ),
      recent: recent.map(({ name, folder, state = "available", bookmarks = 0 }, index) => ({
        id: index + 1,
        name,
        folder,
        state,
        bookmarks,
      })),
      toJoin: toJoin.map(({ name, bytes }, id) => ({ id, name, size: bytes.length })),
      responses,
      failures,
      delays,
    });
    await this.page.goto("/");
    if (waitForPage) await this.waitForPage();
  }

  /** Põe os bytes dos PDFs do cenário em `/<folder>/<id>`, de onde o Rust simulado os lê. */
  private async serve(
    folder: string,
    find: (id: number) => { bytes: Buffer } | undefined,
  ): Promise<void> {
    await this.page.route(`**/${folder}/*`, async (route) => {
      const id = Number(new URL(route.request().url()).pathname.split("/").pop());
      const found = find(id);
      await route.fulfill(
        found ? { body: found.bytes, contentType: "application/pdf" } : { status: 404 },
      );
    });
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

  /** O texto copiado. O Windows o devolve com a quebra de linha dele, que aqui é uma só. */
  async clipboard(): Promise<string> {
    const text = await this.page.evaluate(() => navigator.clipboard.readText());
    return text.replaceAll("\r\n", "\n");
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
    const violations = await page.evaluate(() => window.cspViolations ?? []);
    expect(violations, "o app não pode depender do que a CSP recusa").toEqual([]);
  },
});
