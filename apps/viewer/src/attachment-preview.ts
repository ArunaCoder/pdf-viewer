// A pré-visualização de um anexo, num diálogo: o conteúdo de um lado, o que o PDF diz dele do
// outro, e os gestos embaixo.

import { integrityNote, isBlocked, RUNS_CODE, relationshipLabel } from "./attachment-notes";
import type { FoundIn } from "./attachment-search-view";
import { renderDocument } from "./document-preview";
import { append, clear, el } from "./dom";
import { attachmentMeta, formatBytes, formatIsoDate, originLabel, typeLabel } from "./format";
import { type IconName, icon } from "./icons";
import {
  type Attachment,
  type AttachmentKind,
  attachmentBytes,
  attachmentDocumentPreview,
  errorMessage,
  type Integrity,
  toFailure,
  verifyAttachment,
} from "./ipc";
import { PreviewFind } from "./preview-find";
import { decodeText } from "./text-encoding";
import { button, modal } from "./ui";

/**
 * O teto do texto exibido na prévia; o resto do arquivo fica para salvar. O Rust manda um pouco
 * mais que isto (`MAX_TEXT_PREVIEW_BYTES`).
 */
const MAX_PREVIEW_CHARS = 400_000;

/** A largura em que os detalhes ficam embaixo do conteúdo: a de `styles/narrow.css`. */
const STACKED = "(max-width: 860px)";

const KIND_ICONS: Record<AttachmentKind, IconName> = {
  pdf: "file-pdf",
  image: "image",
  text: "file-text",
  document: "file-text",
  other: "archive",
};

/** O ícone do anexo; o que o app não abre leva o de alerta, seja qual for o tipo. */
export function attachmentIcon(attachment: Attachment): IconName {
  return isBlocked(attachment) ? "shield-alert" : KIND_ICONS[attachment.kind];
}

/** O que falta na lista, ou por que um anexo não abre. */
export function warningNote(text: string): HTMLElement {
  return el("p", { class: "attachment-note" }, [icon("alert", 16), el("span", { text })]);
}

export interface PreviewHost {
  documentId: number;
  openAsTab(attachment: Attachment): Promise<void>;
  openExternally(attachment: Attachment): Promise<void>;
  save(attachment: Attachment): Promise<void>;
}

export class AttachmentPreview {
  private objectUrl: string | null = null;
  /** O diálogo fechou: o que ainda vinha não tem mais onde aparecer. */
  private closed = false;

  private find: PreviewFind | null = null;

  /** Com `found`, a prévia abre no termo que a busca achou no anexo. */
  constructor(
    private readonly host: PreviewHost,
    private readonly attachment: Attachment,
    private readonly found: FoundIn | null,
  ) {}

  open(): void {
    const { attachment, host, found } = this;
    const { dialog, body, footer, close, closed } = modal({
      title: attachment.name,
      subtitle: attachmentMeta(attachment),
      icon: attachmentIcon(attachment),
      size: "lg",
    });
    const stage = el("div", { class: "preview-stage" });
    const integrity = el("div", { class: "integrity pending" }, [
      el("span", { class: "spinner" }),
      el("span", { text: "Conferindo o arquivo…" }),
    ]);
    body.classList.add("preview");
    const blocked = isBlocked(attachment);
    const refusal = blocked ? warningNote(errorMessage("blocked_executable")) : null;
    if (found && attachment.kind !== "pdf") this.find = new PreviewFind(found, dialog);
    body.append(
      this.find ? el("div", { class: "preview-main" }, [this.find.root, stage]) : stage,
      el("aside", { class: "preview-details" }, [refusal, this.details(), integrity]),
    );

    const external = button({
      label: "Abrir com o aplicativo padrão",
      icon: "external",
      onClick: () => host.openExternally(attachment),
    });
    if (blocked) {
      external.disabled = true;
      external.title = errorMessage("blocked_executable");
    }
    const asTab = attachment.kind === "pdf";
    footer.append(
      external,
      button({
        label: "Salvar como…",
        icon: "download",
        variant: asTab ? "ghost" : "primary",
        onClick: () => host.save(attachment),
      }),
    );
    if (asTab) {
      footer.append(
        button({
          label: "Abrir em nova aba",
          icon: "arrow-up-right",
          variant: "primary",
          onClick: () => {
            close();
            void host.openAsTab(attachment);
          },
        }),
      );
    }
    void closed.then(() => this.release());
    // Nesta ordem: mostrar já confere, e pedir os dois juntos extrairia o anexo duas vezes.
    void this.fillStage(stage).then(() => this.checkIntegrity(integrity));
  }

  /** O que o PDF diz do anexo; recolhido onde ficaria com o lugar do conteúdo. */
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
      ["Relação com o PDF", relationshipLabel(a.relationship)],
      ["Descrição", a.description],
    ];
    const details = el("details", { class: "preview-facts" }, [
      el("summary", {}, [icon("chevron-right", 14), "Detalhes"]),
      el(
        "dl",
        { class: "properties compact" },
        rows
          .filter((row): row is [string, string] => row[1] !== null)
          .flatMap(([label, value]) => [el("dt", { text: label }), el("dd", { text: value })]),
      ),
    ]);
    details.open = !window.matchMedia(STACKED).matches;
    return details;
  }

  private async fillStage(stage: HTMLElement): Promise<void> {
    const a = this.attachment;
    if (a.kind === "pdf") {
      stage.append(
        placeholder(
          "file-pdf",
          "Documento PDF",
          "Abra em nova aba para ler, buscar e anotar como em qualquer documento.",
        ),
      );
      return;
    }
    if (a.kind === "other") {
      stage.append(
        isBlocked(a)
          ? placeholder(
              "shield-alert",
              RUNS_CODE,
              "Programas, scripts, atalhos e imagens de disco anexados a um PDF são um meio comum de ataque.",
            )
          : placeholder(
              "archive",
              "Sem pré-visualização",
              "Este tipo de arquivo não tem pré-visualização. Salve-o ou abra com o aplicativo padrão.",
            ),
      );
      return;
    }
    stage.append(
      el("div", { class: "drawer-loading" }, [el("span", { class: "spinner" }), "Carregando…"]),
    );
    const { documentId } = this.host;
    try {
      if (a.kind === "document") {
        const preview = await attachmentDocumentPreview(documentId, a.id);
        clear(stage);
        stage.classList.add("document");
        stage.append(renderDocument(preview));
        await this.find?.showDocument(stage);
        return;
      }
      if (this.find) {
        await this.find.showText(stage);
        return;
      }
      const bytes = await attachmentBytes(documentId, a.id);
      if (this.closed) return;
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
          "O conteúdo não é uma imagem que o Violeta consiga mostrar.",
        ),
      );
    });
    stage.classList.add("checkerboard");
    stage.append(image);
  }

  private async checkIntegrity(target: HTMLElement): Promise<void> {
    if (this.closed) return;
    try {
      const verdict = await verifyAttachment(this.host.documentId, this.attachment.id);
      renderIntegrity(target, verdict);
    } catch (error) {
      target.className = "integrity bad";
      clear(target);
      target.append(icon("alert", 16), el("span", { text: toFailure(error).message }));
    }
  }

  private release(): void {
    this.closed = true;
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    this.objectUrl = null;
    this.find?.close();
  }
}

function placeholder(iconName: IconName, title: string, text: string): HTMLElement {
  return el("div", { class: "preview-placeholder" }, [
    el("span", { class: "preview-placeholder-icon" }, [icon(iconName, 34)]),
    el("strong", { text: title }),
    el("p", { text }),
  ]);
}

function showText(stage: HTMLElement, bytes: ArrayBuffer): void {
  const { text } = decodeText(bytes);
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
