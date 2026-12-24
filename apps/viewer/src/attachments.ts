// O painel de anexos do documento e a pré-visualização de cada anexo.
//
// Tudo o que se decide sobre um anexo — tipo, se pode abrir, se confere com o que o PDF
// declara — vem pronto do Rust. Aqui só se escolhe como mostrar.

import { askAboutBlocked, confirmOpen } from "./attachment-dialogs";
import {
  batchNotice,
  blockedOnes,
  integrityNote,
  missingNote,
  savedNotice,
} from "./attachment-notes";
import { renderDocument } from "./document-preview";
import { append, clear, el } from "./dom";
import {
  attachmentMeta,
  countLabel,
  formatBytes,
  formatIsoDate,
  originLabel,
  splitFileName,
  typeLabel,
} from "./format";
import { type IconName, icon } from "./icons";
import {
  type Attachment,
  type AttachmentKind,
  type AttachmentListing,
  attachmentBytes,
  attachmentDocumentPreview,
  type DocumentInfo,
  errorMessage,
  type Integrity,
  type IpcFailure,
  openAttachmentAsDocument,
  openAttachmentExternally,
  saveAllAttachments,
  saveAttachment,
  toFailure,
  type Unreadable,
  verifyAttachment,
} from "./ipc";
import { button, modal, toast, withProgress } from "./ui";

/**
 * O teto do texto exibido na prévia; o resto do arquivo fica para salvar. O Rust manda um pouco
 * mais que isto (`MAX_TEXT_PREVIEW_BYTES`).
 */
const MAX_PREVIEW_CHARS = 400_000;

const KIND_ICONS: Record<AttachmentKind, IconName> = {
  pdf: "file-pdf",
  image: "image",
  text: "file-text",
  document: "file-text",
  other: "archive",
};

export interface AttachmentHost {
  documentId: number;
  /** Abre o documento que saiu de um anexo numa aba nova. */
  openDocument(info: DocumentInfo): void;
}

/** Um clipe desenhado na página: o nome que o pdf.js leu e a página em que ele está. */
export interface Clip {
  name: string;
  page: number;
}

/**
 * O anexo da lista que corresponde ao clipe. O nome pode ter sido limpo pelo Rust, e então
 * vale o único anexo daquela página.
 */
export function attachmentOfClip(attachments: Attachment[], clip: Clip): Attachment | null {
  const onPage = attachments.filter(
    ({ origin }) => origin.kind === "page" && origin.number === clip.page,
  );
  const sameName = (attachment: Attachment): boolean => attachment.name === clip.name;
  const only = onPage.length === 1 ? onPage[0] : undefined;
  return onPage.find(sameName) ?? only ?? attachments.find(sameName) ?? null;
}

/** O que o painel mostra: carregando, a lista, ou a falha da leitura. */
type PanelState =
  | { kind: "loading" }
  | { kind: "ready"; listing: AttachmentListing }
  | { kind: "failed"; failure: IpcFailure };

export class AttachmentsPanel {
  readonly root: HTMLElement;
  private readonly body = el("div", { class: "drawer-body" });
  private readonly count = el("span", { class: "drawer-count" });
  private readonly saveAll: HTMLButtonElement;
  private state: PanelState = { kind: "loading" };
  /** O clipe da página que a pessoa acionou, até a próxima lista ou o próximo clipe. */
  private clip: Clip | null = null;
  private readonly opening = new Set<number>();

  constructor(
    private readonly host: AttachmentHost,
    onClose: () => void,
  ) {
    this.saveAll = button({
      label: "Salvar todos",
      icon: "download",
      variant: "soft",
      size: "sm",
      onClick: () => this.saveEverything(),
    });
    this.root = el("aside", { class: "drawer", attrs: { "aria-label": "Anexos" } }, [
      el("header", { class: "drawer-header" }, [
        el("div", { class: "drawer-title" }, [
          el("span", { class: "drawer-title-icon" }, [icon("paperclip", 17)]),
          el("h2", { text: "Anexos" }),
          this.count,
        ]),
        el("div", { class: "drawer-actions" }, [
          this.saveAll,
          button({ icon: "x", title: "Fechar painel", size: "sm", onClick: onClose }),
        ]),
      ]),
      this.body,
    ]);
    this.render();
  }

  /** Quantos anexos legíveis o documento tem; `null` enquanto não se sabe. */
  get attachmentCount(): number | null {
    return this.state.kind === "ready" ? this.state.listing.attachments.length : null;
  }

  get failed(): boolean {
    return this.state.kind === "failed";
  }

  setListing(listing: AttachmentListing): void {
    this.state = { kind: "ready", listing };
    this.render();
    // O clipe pode ter sido clicado antes de a lista chegar.
    if (this.clip) this.reveal(this.clip);
  }

  setFailure(failure: IpcFailure): void {
    this.state = { kind: "failed", failure };
    this.render();
  }

  /** Destaca o anexo do clipe da página e leva o foco a ele. */
  reveal(clip: Clip): void {
    this.clip = clip;
    if (this.state.kind !== "ready") return;
    this.clip = null;
    const id = attachmentOfClip(this.state.listing.attachments, clip)?.id;
    for (const node of this.body.querySelectorAll<HTMLElement>(".attachment")) {
      const chosen = node.dataset.attachment === String(id);
      node.classList.toggle("revealed", chosen);
      if (!chosen) continue;
      node.scrollIntoView({ block: "nearest" });
      node.querySelector<HTMLElement>(".attachment-name")?.focus({ preventScroll: true });
    }
  }

  private render(): void {
    clear(this.body);
    this.saveAll.hidden = !(
      this.state.kind === "ready" && this.state.listing.attachments.length > 1
    );
    switch (this.state.kind) {
      case "loading":
        this.count.textContent = "";
        this.body.append(
          el("div", { class: "drawer-loading" }, [
            el("span", { class: "spinner" }),
            "Lendo anexos…",
          ]),
        );
        return;
      case "failed":
        this.count.textContent = "";
        this.body.append(
          emptyState("alert", "Não foi possível ler os anexos", this.state.failure.message),
        );
        return;
      case "ready":
        this.renderListing(this.state.listing);
        return;
    }
  }

  private renderListing(listing: AttachmentListing): void {
    const { attachments, unreadable } = listing;
    const missing = missingNote(listing);
    this.count.textContent = attachments.length > 0 ? String(attachments.length) : "";
    if (attachments.length === 0 && missing !== null) {
      this.body.append(emptyState("alert", "Não foi possível ler os anexos", missing));
    } else if (attachments.length === 0 && unreadable.length === 0) {
      this.body.append(
        emptyState("paperclip", "Nenhum anexo", "Este PDF não carrega arquivos anexados."),
      );
    } else if (missing !== null) {
      this.body.append(warningNote(missing));
    }
    if (attachments.length > 0) {
      this.body.append(
        el(
          "ul",
          { class: "attachment-list" },
          attachments.map((attachment) => this.item(attachment)),
        ),
      );
    }
    append(this.body, [
      unreadableSection(
        unreadable.filter((item) => item.reason === "missing_stream"),
        ["anexo perdido", "anexos perdidos"],
        "Estes arquivos estão na lista de anexos do PDF, mas o conteúdo deles não pôde ser encontrado.",
      ),
      unreadableSection(
        unreadable.filter((item) => item.reason === "not_embedded"),
        ["arquivo citado fora do PDF", "arquivos citados fora do PDF"],
        "O documento referencia estes arquivos, mas eles não estão embutidos nele.",
      ),
    ]);
  }

  private item(attachment: Attachment): HTMLElement {
    // O nome do arquivo vai junto do gesto: fora da linha dele — no leitor de tela, na lista
    // de botões — "Salvar como…" não diria de qual anexo.
    const action = (title: string, iconName: IconName, run: () => unknown): HTMLButtonElement =>
      button({
        icon: iconName,
        title,
        size: "sm",
        attrs: { "aria-label": `${title}: ${attachment.name}` },
        onClick: run,
      });
    const primary =
      attachment.kind === "pdf"
        ? action("Abrir em nova aba", "arrow-up-right", () => this.openAsTab(attachment))
        : action("Visualizar", "eye", () => this.preview(attachment));
    const name = el(
      "button",
      {
        class: "attachment-name",
        // As duas metades do nome seriam lidas como duas palavras.
        attrs: { type: "button", "aria-label": attachment.name },
        on: { click: () => void this.activate(attachment) },
      },
      nameParts(attachment.name),
    );
    return el(
      "li",
      {
        class: `attachment kind-${attachment.kind}`,
        dataset: { attachment: String(attachment.id) },
        title: attachment.name,
        on: {
          dblclick: (event) => {
            // O duplo clique num botão da linha já fez o que o botão diz.
            if ((event.target as Element).closest("button")) return;
            void this.activate(attachment);
          },
        },
      },
      [
        el("span", { class: "attachment-icon" }, [
          icon(KIND_ICONS[attachment.kind], 20),
          el("span", { class: "attachment-ext", text: typeLabel(attachment) }),
        ]),
        el("div", { class: "attachment-text" }, [
          name,
          el("span", { class: "attachment-meta", text: attachmentMeta(attachment) }),
          attachment.description
            ? el("span", { class: "attachment-desc", text: attachment.description })
            : null,
        ]),
        el("div", { class: "attachment-actions" }, [
          primary,
          action("Salvar como…", "download", () => this.save(attachment)),
          action("Detalhes", "info", () => this.preview(attachment)),
        ]),
      ],
    );
  }

  /** O gesto principal (o nome do anexo, o duplo clique): PDF abre em aba, o resto, a prévia. */
  private async activate(attachment: Attachment): Promise<void> {
    if (attachment.kind === "pdf") await this.openAsTab(attachment);
    else this.preview(attachment);
  }

  async openAsTab(attachment: Attachment): Promise<void> {
    // O segundo clique de um duplo clique não abre a segunda aba.
    if (this.opening.has(attachment.id)) return;
    this.opening.add(attachment.id);
    try {
      const info = await withProgress(
        `Abrindo ${attachment.name}…`,
        openAttachmentAsDocument(this.host.documentId, attachment.id),
      );
      this.host.openDocument(info);
      warnIfSuspect(attachment, await verifyAttachment(this.host.documentId, attachment.id));
    } catch (error) {
      toast("error", toFailure(error).message);
    } finally {
      this.opening.delete(attachment.id);
    }
  }

  async save(attachment: Attachment): Promise<void> {
    try {
      const saved = await saveAttachment(this.host.documentId, attachment.id);
      if (!saved) return;
      const { kind, text } = savedNotice(attachment, saved);
      toast(kind, text);
    } catch (error) {
      toast("error", toFailure(error).message);
    }
  }

  async openExternally(attachment: Attachment): Promise<void> {
    const { open } = attachment;
    const asks = open.verdict === "confirm";
    if (asks && !(await confirmOpen(attachment, open.risk))) return;
    try {
      const integrity = await openAttachmentExternally(this.host.documentId, attachment.id, asks);
      warnIfSuspect(attachment, integrity);
    } catch (error) {
      toast("error", toFailure(error).message);
    }
  }

  private async saveEverything(): Promise<void> {
    if (this.state.kind !== "ready") return;
    const { attachments } = this.state.listing;
    const blocked = blockedOnes(attachments);
    const choice =
      blocked.length > 0
        ? await askAboutBlocked(blocked, attachments.length - blocked.length)
        : "include";
    if (choice === null) return;
    try {
      const batch = await saveAllAttachments(this.host.documentId, choice === "include");
      if (!batch) return;
      const { kind, text } = batchNotice(batch);
      toast(kind, text);
    } catch (error) {
      toast("error", toFailure(error).message);
    }
  }

  preview(attachment: Attachment): void {
    new AttachmentPreview(this, this.host.documentId, attachment).open();
  }
}

/** Os arquivos citados que não rendem anexo, com o porquê; nada quando não há nenhum. */
function unreadableSection(
  items: Unreadable[],
  [singular, plural]: [string, string],
  explanation: string,
): HTMLElement | null {
  if (items.length === 0) return null;
  return el("section", { class: "unreadable" }, [
    el("h3", { text: countLabel(items.length, singular, plural) }),
    el("p", { class: "muted", text: explanation }),
    el(
      "ul",
      {},
      items.map((item) =>
        el("li", {}, [
          icon(item.reason === "not_embedded" ? "external" : "alert", 14),
          el("span", { text: item.name ?? "Arquivo sem nome" }),
          el("span", { class: "muted", text: ` · ${originLabel(item.origin)}` }),
        ]),
      ),
    ),
  ]);
}

/** O nome com a extensão sempre à vista, por mais comprido que ele seja. */
function nameParts(name: string): HTMLElement[] {
  const [head, tail] = splitFileName(name);
  return [
    el("span", { class: "name-head", text: head }),
    el("span", { class: "name-tail", text: tail }),
  ];
}

function warnIfSuspect(attachment: Attachment, verdict: Integrity): void {
  const { suspect, text } = integrityNote(verdict);
  if (suspect) toast("warning", `${attachment.name}: ${text}`);
}

function warningNote(text: string): HTMLElement {
  return el("p", { class: "attachment-note" }, [icon("alert", 16), el("span", { text })]);
}

function emptyState(iconName: IconName, title: string, text: string): HTMLElement {
  return el("div", { class: "empty-note" }, [
    el("span", { class: "empty-icon" }, [icon(iconName, 26)]),
    el("strong", { text: title }),
    el("p", { text }),
  ]);
}

// ── Pré-visualização ───────────────────────────────────────────────────────

class AttachmentPreview {
  private objectUrl: string | null = null;

  constructor(
    private readonly panel: AttachmentsPanel,
    private readonly documentId: number,
    private readonly attachment: Attachment,
  ) {}

  open(): void {
    const attachment = this.attachment;
    const { body, footer, close, closed } = modal({
      title: attachment.name,
      subtitle: attachmentMeta(attachment),
      icon: KIND_ICONS[attachment.kind],
      size: "lg",
    });
    const stage = el("div", { class: "preview-stage" });
    const integrity = el("div", { class: "integrity pending" }, [
      el("span", { class: "spinner" }),
      el("span", { text: "Conferindo integridade…" }),
    ]);
    body.classList.add("preview");
    const isBlocked = attachment.open.verdict === "blocked";
    const refusal = isBlocked ? warningNote(errorMessage("blocked_executable")) : null;
    body.append(
      stage,
      el("aside", { class: "preview-details" }, [refusal, this.details(), integrity]),
    );

    const external = button({
      label: "Abrir no app padrão",
      icon: "external",
      onClick: () => this.panel.openExternally(attachment),
    });
    if (isBlocked) {
      external.disabled = true;
      external.title = errorMessage("blocked_executable");
    }
    footer.append(
      external,
      button({
        label: "Salvar como…",
        icon: "download",
        onClick: () => this.panel.save(attachment),
      }),
      attachment.kind === "pdf"
        ? button({
            label: "Abrir em nova aba",
            icon: "arrow-up-right",
            variant: "primary",
            onClick: () => {
              close();
              void this.panel.openAsTab(attachment);
            },
          })
        : button({ label: "Fechar", variant: "primary", onClick: close }),
    );
    void closed.then(() => this.release());
    // Nesta ordem: mostrar já confere, e pedir os dois juntos extrairia o anexo duas vezes.
    void this.fillStage(stage).then(() => this.checkIntegrity(integrity));
  }

  private details(): HTMLElement {
    const a = this.attachment;
    const rows: Array<[string, string | null]> = [
      ["Tipo", typeLabel(a)],
      ["Tipo que o PDF declara", a.mimeType],
      ["Nome ao salvar", a.fileName === a.name ? null : a.fileName],
      ["Pasta", a.folder.length > 0 ? a.folder.join(" › ") : null],
      ["Tamanho declarado", a.declaredSize === null ? null : formatBytes(a.declaredSize)],
      ["Anexado a", originLabel(a.origin)],
      ["Criado em", formatIsoDate(a.created)],
      ["Modificado em", formatIsoDate(a.modified)],
      ["Relação com o PDF", a.relationship],
      ["Descrição", a.description],
    ];
    return el(
      "dl",
      { class: "properties compact" },
      rows
        .filter((row): row is [string, string] => row[1] !== null)
        .flatMap(([label, value]) => [el("dt", { text: label }), el("dd", { text: value })]),
    );
  }

  private async fillStage(stage: HTMLElement): Promise<void> {
    const a = this.attachment;
    if (a.kind === "pdf") {
      stage.append(
        placeholder(
          "file-pdf",
          "Documento PDF",
          "Abra em uma nova aba para ler com todos os recursos do visualizador.",
        ),
      );
      return;
    }
    if (a.kind === "other") {
      stage.append(
        a.open.verdict === "blocked"
          ? placeholder(
              "shield-alert",
              "Pode executar código",
              "Programas, scripts, atalhos e imagens de disco anexados a um PDF são um meio comum de ataque.",
            )
          : placeholder(
              "archive",
              "Sem pré-visualização",
              "Este tipo de arquivo não tem pré-visualização. Salve-o ou abra no app padrão.",
            ),
      );
      return;
    }
    stage.append(
      el("div", { class: "drawer-loading" }, [el("span", { class: "spinner" }), "Carregando…"]),
    );
    try {
      if (a.kind === "document") {
        const preview = await attachmentDocumentPreview(this.documentId, a.id);
        clear(stage);
        stage.classList.add("document");
        stage.append(renderDocument(preview));
        return;
      }
      const bytes = await attachmentBytes(this.documentId, a.id);
      clear(stage);
      if (a.kind === "image") this.showImage(stage, bytes);
      else showText(stage, bytes);
    } catch (error) {
      clear(stage);
      stage.append(placeholder("alert", "Não foi possível carregar", toFailure(error).message));
    }
  }

  private showImage(stage: HTMLElement, bytes: ArrayBuffer): void {
    this.objectUrl = URL.createObjectURL(
      new Blob([bytes], { type: this.attachment.imageType ?? "" }),
    );
    const image = el("img", {
      class: "preview-image",
      attrs: { alt: this.attachment.name, src: this.objectUrl },
    });
    image.addEventListener("error", () => {
      image.replaceWith(
        placeholder(
          "image",
          "Imagem ilegível",
          "O conteúdo não é uma imagem que o visualizador consiga desenhar.",
        ),
      );
    });
    stage.classList.add("checkerboard");
    stage.append(image);
  }

  private async checkIntegrity(target: HTMLElement): Promise<void> {
    try {
      const verdict = await verifyAttachment(this.documentId, this.attachment.id);
      renderIntegrity(target, verdict);
    } catch (error) {
      target.className = "integrity bad";
      clear(target);
      target.append(icon("alert", 16), el("span", { text: toFailure(error).message }));
    }
  }

  private release(): void {
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    this.objectUrl = null;
  }
}

function placeholder(iconName: IconName, title: string, text: string): HTMLElement {
  return el("div", { class: "preview-placeholder" }, [
    el("span", { class: "preview-placeholder-icon" }, [icon(iconName, 34)]),
    el("strong", { text: title }),
    el("p", { text }),
  ]);
}

/** O texto do anexo: UTF-8 quando é, Windows-1252 (o legado dos sistemas brasileiros) quando não. */
export function decodeText(bytes: ArrayBuffer): string {
  const view = new Uint8Array(bytes);
  if (view[0] === 0xff && view[1] === 0xfe) return new TextDecoder("utf-16le").decode(view);
  if (view[0] === 0xfe && view[1] === 0xff) return new TextDecoder("utf-16be").decode(view);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(view);
  } catch {
    return new TextDecoder("windows-1252").decode(view);
  }
}

function showText(stage: HTMLElement, bytes: ArrayBuffer): void {
  const text = decodeText(bytes);
  const truncated = text.length > MAX_PREVIEW_CHARS;
  append(stage, [
    el("pre", { class: "preview-text", text: truncated ? text.slice(0, MAX_PREVIEW_CHARS) : text }),
    truncated
      ? el("p", {
          class: "preview-note",
          text: "Pré-visualização truncada. Salve o arquivo para ver o conteúdo completo.",
        })
      : null,
  ]);
}

function renderIntegrity(target: HTMLElement, verdict: Integrity): void {
  const { suspect, text } = integrityNote(verdict);
  target.className = suspect ? "integrity bad" : "integrity neutral";
  clear(target);
  target.append(icon(suspect ? "alert" : "info", 16), el("span", { text }));
}
