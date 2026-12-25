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
  FileOnDisk,
  LeftTab,
  ReadingView,
  RecentEntry,
  RecentState,
  ReopenedTab,
  Session,
  Signature,
  SignatureCheck,
  VerifiedListing,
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
  /** O que se apura de cada assinatura, na ordem delas; sem isto, nada se confere. */
  checks?: SignatureCheck[];
  /** Se pode haver outras assinaturas, que o Rust não conseguiu ler. */
  lostSignatures?: boolean;
  /** Os marcadores que a pessoa já tinha feito nele. */
  bookmarks?: Bookmark[];
  /** Documento que veio de um anexo, sem arquivo próprio em disco. */
  fromAttachment?: boolean;
  /** A pasta do arquivo; sem ela, a dos documentos. */
  folder?: string;
  /** Ainda não abriu quando a página sobe; chega com `deliver`. */
  later?: boolean;
  /** Aba da última vez, que o Rust ainda não leu do disco. */
  waiting?: boolean;
  /** Como ele foi deixado da última vez. */
  view?: ReadingView;
  /** Tão grande que o app o lê por faixas. */
  ranged?: boolean;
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

/** Um recente que o Rust simulado lista; sem `state`, o arquivo está no lugar. O que tem o nome
 * de um documento do cenário abre como ele. */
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
  /** Todos os documentos do cenário, abertos ou não. */
  files: DocumentInfo[];
  settings: Settings;
  settingsChange: SettingsChange;
  listings: Record<number, AttachmentListing>;
  signatures: Record<number, VerifiedListing>;
  /** Os arquivos que se leem por faixas. */
  ranged: number[];
  emptyListing: AttachmentListing;
  /** Os bytes vêm de `/__content/<id>`; aqui fica o resto. */
  contents: Record<number, Omit<FakeContent, "bytes"> & { size: number }>;
  bookmarks: Record<number, Bookmark[]>;
  recent: Array<RecentEntry & { state: RecentState; bookmarks: number }>;
  toJoin: ChosenFile[];
  responses: Record<string, unknown>;
  failures: Record<string, string>;
  delays: Record<string, number>;
}

/** O andamento da página, em ms desde que ela abriu. */
interface Pace {
  /** Os quadros pedidos: quando, e quanto demoraram. O que ainda não veio fica com `null`. */
  frames: Array<{ asked: number; took: number | null }>;
  /** A maior pausa entre duas batidas de um relógio de 50 ms, e quando ela terminou. */
  pause: { ended: number; took: number };
  /** Quando cada comando foi pedido ao Rust. */
  commands: Array<{ command: string; at: number }>;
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
    /** Só existe nos testes: o comando que respondia passa a falhar, com este código. */
    breakRust: (command: string, code: string) => void;
    /** Só existe nos testes: o andamento da página, para explicar uma demora. */
    pace: Pace;
    /** Só existe nos testes: o arquivo `file` passa a ter outra versão, ou some com `null`. */
    changeFile: (file: number, version: string | null) => void;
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
  const now = (): number => Math.round(performance.now());
  const pace: Pace = { frames: [], pause: { ended: 0, took: 0 }, commands: [] };
  window.pace = pace;
  // Só se anota: um quadro a mais, pedido daqui, esconderia o que se procura.
  const requestFrame = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (callback) => {
    const frame: Pace["frames"][number] = { asked: now(), took: null };
    pace.frames.push(frame);
    return requestFrame((time) => {
      frame.took = now() - frame.asked;
      callback(time);
    });
  };
  let beat = now();
  setInterval(() => {
    const at = now();
    if (at - beat > pace.pause.took) pace.pause = { ended: at, took: at - beat };
    beat = at;
  }, 50);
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
  window.breakRust = (command, code) => {
    setup.failures[command] = code;
  };
  window.recoverRust = (command) => {
    delete setup.failures[command];
  };
  // O arquivo aberto de novo é outro documento, com outro id. O do cenário, de 1 a 100, é o
  // resto da divisão.
  let openings = 0;
  const fileOf = (id: unknown): number => ((Number(id) - 1) % 100) + 1;
  // A versão de cada arquivo no disco, e a que cada documento guarda; sem nenhuma, a primeira.
  const onDisk = new Map<number, string>();
  const opened = new Map<number, string>();
  const away = new Set<number>();
  window.changeFile = (file, version) => {
    if (version === null) away.add(file);
    else {
      away.delete(file);
      onDisk.set(file, version);
    }
  };
  const diskState = (id: number): FileOnDisk => {
    const version = onDisk.get(fileOf(id)) ?? "";
    if (away.has(fileOf(id))) return { state: "away" };
    return version === (opened.get(id) ?? "") ? { state: "same" } : { state: "changed", version };
  };
  const openAgain = (info: DocumentInfo, view: ReadingView | null): DocumentInfo => {
    openings += 1;
    const id = info.id + openings * 100;
    opened.set(id, onDisk.get(info.id) ?? "");
    return { ...info, id, view };
  };
  // Como no Rust, o documento é o da abertura, mude o arquivo ou suma.
  const held = new Map<number, ArrayBuffer>();
  const MAX_RANGE = 256 * 1024;
  let closedTabs: Array<LeftTab & { info: DocumentInfo }> = [];
  // Os documentos abertos quando se apagou o histórico: só voltam a ser lembrados reabertos.
  const forgotten = new Set<number>();
  const forget = (): void => {
    recent = [];
    closedTabs = [];
    setup.bookmarks = {};
    for (const { id } of [...setup.session.documents, ...setup.offered]) forgotten.add(id);
    for (const id of opened.keys()) forgotten.add(id);
  };
  const remembers = (id: number): boolean =>
    settings.privacy.rememberDocuments &&
    !forgotten.has(id) &&
    setup.files.some((file) => file.id === fileOf(id) && file.path !== null);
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
    close_document: ({ documentId, tab }) => {
      held.delete(Number(documentId));
      const info = setup.files.find(({ id }) => id === fileOf(documentId));
      if (info && tab && settings.privacy.rememberDocuments) {
        closedTabs.push({ ...(tab as LeftTab), info });
      }
      return null;
    },
    reopen_closed_tab: (): ReopenedTab => {
      const tab = closedTabs.pop();
      return tab
        ? { state: "opened", document: openAgain(tab.info, tab.view), place: tab.place }
        : { state: "nothing" };
    },
    file_on_disk: ({ documentId }) => diskState(Number(documentId)),
    reload_document: ({ documentId }) => {
      const info = setup.files.find(({ id }) => id === fileOf(documentId));
      const { state } = diskState(Number(documentId));
      if (state === "away") throw { code: "file_not_found", message: "simulated failure" };
      if (!info || state !== "changed") return null;
      const document = openAgain(info, null);
      if (forgotten.has(Number(documentId))) forgotten.add(document.id);
      return document;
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
      const entry = recent.find(({ id }) => id === recentId);
      const info = setup.files.find(({ name }) => name === entry?.name);
      const state = entry?.state;
      if (info && state === "available") return openAgain(info, info.view);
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
      const id = Number(documentId);
      const bytes =
        held.get(id) ?? (await (await fetch(`/__document/${fileOf(id)}`)).arrayBuffer());
      if (!setup.ranged.includes(fileOf(id))) return bytes;
      held.set(id, bytes);
      return { size: bytes.byteLength, maxRange: MAX_RANGE };
    },
    document_range: ({ documentId, begin, end }) => {
      const bytes = held.get(Number(documentId));
      if (!bytes) throw { code: "unknown_document", message: "simulated failure" };
      const [from, to] = [Number(begin), Number(end)];
      if (from < 0 || from > to || to > bytes.byteLength || to - from > MAX_RANGE) {
        throw { code: "internal", message: `bytes ${from} to ${to} were refused` };
      }
      return bytes.slice(from, to);
    },
    list_attachments: ({ documentId }) => setup.listings[fileOf(documentId)] ?? setup.emptyListing,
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
    open_attachment_as_document: ({ documentId, attachmentId }) => {
      const content = setup.contents[Number(attachmentId)];
      if (content?.failure) throw { code: content.failure, message: "simulated failure" };
      return {
        id: 50 + Number(attachmentId),
        name:
          setup.listings[fileOf(documentId)]?.attachments.find(({ id }) => id === attachmentId)
            ?.name ?? "anexo.pdf",
        size: content?.size ?? 0,
        path: null,
        parentId: documentId,
        view: null,
      };
    },
    list_bookmarks: ({ documentId }) => ({
      bookmarks: remembers(Number(documentId)) ? (setup.bookmarks[fileOf(documentId)] ?? []) : [],
      kept: remembers(Number(documentId)),
    }),
    set_bookmarks: ({ documentId, bookmarks }) => {
      if (!remembers(Number(documentId))) return false;
      setup.bookmarks[fileOf(documentId)] = bookmarks as Bookmark[];
      return true;
    },
    count_bookmarks: ({ recentId }) =>
      recent
        .filter(({ id }) => recentId === null || id === recentId)
        .reduce((sum, { bookmarks }) => sum + bookmarks, 0) +
      (recentId === null ? Object.values(setup.bookmarks).flat().length : 0),
    pick_image: async () => (await fetch("/__image")).arrayBuffer(),
    save_document_copy: () => ({ path: "C:\\Documentos\\copia.pdf", place: 1, original: false }),
    save_document: () => ({ path: "C:\\Documentos\\original.pdf", place: 2, original: true }),
    save_edited_copy: () => ({ path: "C:\\Documentos\\copia.pdf", place: 3, original: false }),
    show_saved: () => null,
    pick_files_to_join: () => setup.toJoin,
    chosen_file_bytes: async ({ fileId }) => {
      const response = await fetch(`/__chosen/${String(fileId)}`);
      if (!response.ok) throw { code: "file_not_found", message: "simulated failure" };
      return response.arrayBuffer();
    },
    save_new_file: () => ({ path: "C:\\Documentos\\novo.pdf", place: 4, id: 90 }),
    export_text: () => ({ path: "C:\\Documentos\\texto.txt", place: 5 }),
    close_window: () => ({ state: "closed" }),
    list_signatures: ({ documentId }) => {
      const { signatures = [], incomplete = false } = setup.signatures[fileOf(documentId)] ?? {};
      return { signatures: signatures.map(({ check: _, ...signature }) => signature), incomplete };
    },
    verify_signatures: ({ documentId }) => setup.signatures[fileOf(documentId)],
    save_attachment_report: () => ({
      path: "C:\\Documentos\\relação.csv",
      place: 7,
      listed: 1,
      unread: [],
      incomplete: false,
    }),
    stop_attachment_report: () => null,
    save_attachment: () => ({
      path: "C:\\Documentos\\anexo.xml",
      place: 6,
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
    pace.commands.push({ command, at: now() });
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

/** A resposta do Rust quando o Windows não confere. */
const UNCHECKED: SignatureCheck = {
  verdict: "unchecked",
  level: "unknown",
  content: "unchecked",
  reason: "unavailable",
  changes: "none",
  certificate: null,
};

/** A resposta do Rust para uma assinatura boa. */
export function goodCheck(fields: Partial<SignatureCheck> = {}): SignatureCheck {
  return {
    verdict: "valid",
    level: "good",
    content: "intact",
    reason: null,
    changes: "none",
    certificate: {
      subject: "Ana Lima",
      issuer: "Emissor de Teste",
      notBefore: "2025-01-10T12:00:00Z",
      notAfter: "2028-01-10T12:00:00Z",
      period: "current",
      declaredDate: "in_period",
      trust: "trusted",
      authority: null,
    },
    ...fields,
  };
}

/**
 * Em que pé está o desenho da primeira página da aba ativa. Roda dentro da página: é o que se
 * teria perguntado a ela, se a falha acontecesse à vista de alguém.
 */
function pageState() {
  const area = document.querySelector<HTMLElement>(".workspace.active .viewer-container");
  const page = area?.querySelector<HTMLElement>(".page");
  const { frames, pause, commands } = window.pace;
  return {
    now: Math.round(performance.now()),
    // O que esperou mais, ou ainda espera: é um quadro que põe a página na tela.
    frames: frames
      .filter(({ took }) => took === null || took > 200)
      .slice(-10)
      .map(({ asked, took }) => `${asked}: ${took ?? "não veio"}`),
    pause,
    commands: commands.map(({ command, at }) => `${at} ${command}`),
    page: page?.className,
    loaded: page?.dataset.loaded,
    layers: [...(page?.children ?? [])].map(({ className }) => className),
    canvas: page?.querySelector(".canvasWrapper")?.innerHTML.slice(0, 200),
    area: [area?.scrollTop, area?.clientWidth, area?.clientHeight],
    pages: area?.querySelectorAll(".page").length,
    thumbnails: document.querySelectorAll(".thumb-frame.ready").length,
    fonts: [...document.fonts].map(({ family, status }) => `${family}: ${status}`),
    visibility: document.visibilityState,
  };
}

/** O app aberto, com os atalhos que os cenários repetem. */
export class ViewerApp {
  /** Erros do webview durante o teste; todo cenário termina conferindo que não houve. */
  readonly errors: string[] = [];
  /** O que o webview escreveu no console, para explicar uma página que não apareceu. */
  private readonly messages: string[] = [];
  /** Os documentos do cenário, abertos ou por chegar. */
  private infos: DocumentInfo[] = [];
  /** O que há em cada arquivo do cenário; o de nome `name` é o da mesma posição em `infos`. */
  private files: Buffer[] = [];
  private writes = 0;

  constructor(readonly page: Page) {
    page.on("pageerror", (error) => this.errors.push(error.message));
    page.on("console", (message) => this.messages.push(message.text().slice(0, 300)));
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
    this.infos = documents.map(({ name, bytes, fromAttachment, folder, waiting, view }, index) => ({
      id: index + 1,
      name,
      size: waiting ? null : bytes.length,
      path: fromAttachment ? null : `${folder ?? "C:\\Documentos"}\\${name}`,
      parentId: fromAttachment ? 0 : null,
      view: view ?? null,
    }));
    this.files = documents.map(({ bytes }) => bytes);
    const offered = this.infos.filter((_, index) => interrupted && documents[index]?.waiting);
    const opened = this.infos.filter(
      (info, index) => !documents[index]?.later && !offered.includes(info),
    );
    const listings = Object.fromEntries(
      documents.flatMap(({ listing: found }, index) => (found ? [[index + 1, found]] : [])),
    );
    const signatures = Object.fromEntries(
      documents.map(({ signatures: found = [], checks = [], lostSignatures = false }, index) => [
        index + 1,
        {
          signatures: found.map((signature, at) => ({
            ...signature,
            check: checks[at] ?? UNCHECKED,
          })),
          incomplete: lostSignatures,
        },
      ]),
    );
    // O anexo aberto em aba tem o id dele mais cinquenta, longe dos documentos do cenário.
    await this.serve("__document", (id) => this.files[id - 1] ?? contents[id - 50]?.bytes);
    await this.serve("__content", (id) => contents[id]?.bytes);
    await this.serve("__chosen", (id) => toJoin[id]?.bytes);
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
      files: this.infos,
      settings: DEFAULT_SETTINGS,
      settingsChange: settings,
      listings,
      signatures,
      ranged: this.infos
        .filter((_, index) => documents[index]?.ranged === true)
        .map(({ id }) => id),
      emptyListing: listing(),
      contents: Object.fromEntries(
        Object.entries(contents).map(([id, { bytes, ...rest }]) => [
          id,
          { ...rest, size: bytes?.length ?? 0 },
        ]),
      ),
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
  private async serve(folder: string, find: (id: number) => Buffer | undefined): Promise<void> {
    await this.page.route(`**/${folder}/*`, async (route) => {
      const id = Number(new URL(route.request().url()).pathname.split("/").pop());
      const body = find(id);
      await route.fulfill(body ? { body, contentType: "application/pdf" } : { status: 404 });
    });
  }

  /** O Rust entrega o documento `name`, como na segunda instância e no arrastar. */
  async deliver(name: string, { background = false } = {}): Promise<void> {
    const opened = this.infos.filter((info) => info.name === name);
    await this.emit("documents-opened", { opened, failed: [], background });
  }

  /** Outro programa grava `bytes` no arquivo `name`; com `null`, a unidade dele some. */
  async writeFile(name: string, bytes: Buffer | null): Promise<void> {
    const file = this.infos.findIndex((info) => info.name === name);
    if (bytes) this.files[file] = bytes;
    this.writes += 1;
    const version = bytes ? String(this.writes) : null;
    await this.page.evaluate(([id, version]) => window.changeFile(id, version), [
      file + 1,
      version,
    ] as const);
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

  /**
   * Espera a primeira página da aba ativa ter sido desenhada. Não é um `expect`: a cada
   * tentativa que falha, ele descreve a página inteira, e num documento de mil páginas a
   * descrição, repetida, atrasa a própria abertura.
   */
  async waitForPage(): Promise<void> {
    try {
      await this.workspace.locator(".page canvas").first().waitFor({ timeout: 5_000 });
    } catch (error) {
      const state = { ...(await this.page.evaluate(pageState)), console: this.messages };
      throw new Error(`a primeira página não apareceu: ${JSON.stringify(state)}`, { cause: error });
    }
  }

  tab(name: string) {
    // O nome inteiro, e não o que está escrito: na aba apertada, ele aparece cortado.
    return this.page.locator(".tab", {
      has: this.page.locator(`[data-name*=${JSON.stringify(name)}]`),
    });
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
