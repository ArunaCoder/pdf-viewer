// A relação dos anexos: quem lê, resume e grava é o Rust. Daqui saem o pedido, o andamento, que
// pode ser longo, e o aviso do fim.

import { reportNotice } from "./attachment-notes";
import {
  onReportProgress,
  type SavedReport,
  saveAttachmentReport,
  stopAttachmentReport,
  toFailure,
} from "./ipc";
import { savedToast } from "./saved-notice";
import { type Progress, showProgress, toast } from "./ui";

/**
 * Grava onde a pessoa escolher a relação dos anexos `ids`, ou de todos, com `null`. A espera só
 * aparece depois de escolhido o lugar, e tem como parar.
 */
export async function saveReport(documentId: number, ids: number[] | null): Promise<void> {
  const waiting = new ReportWait(documentId);
  const unlisten = await onReportProgress((progress) => {
    if (progress.documentId === documentId) waiting.update(progress.done, progress.total);
  });
  let saved: SavedReport | null;
  try {
    saved = await saveAttachmentReport(documentId, ids);
  } catch (error) {
    toast("error", toFailure(error).message);
    return;
  } finally {
    waiting.end();
    unlisten();
  }
  if (saved) {
    const { kind, text } = reportNotice(saved);
    savedToast(kind, text, saved.place);
  } else if (waiting.isStopped) {
    toast("info", "A relação dos anexos foi cancelada, e nada foi salvo.");
  }
}

/** O andamento da relação, do primeiro anexo até ela acabar ou a pessoa mandar parar. */
class ReportWait {
  isStopped = false;
  private progress: Progress | null = null;

  constructor(private readonly documentId: number) {}

  update(done: number, total: number): void {
    if (this.isStopped) return;
    const text = `Calculando o SHA-256 dos anexos… ${done} de ${total}`;
    if (this.progress) this.progress.update(text);
    else this.progress = showProgress(text, () => this.stop());
  }

  end(): void {
    this.progress?.end();
  }

  private stop(): void {
    this.isStopped = true;
    // O anexo que está sendo lido vai até o fim.
    this.progress?.update("Cancelando a relação dos anexos…");
    void stopAttachmentReport(this.documentId).catch((error: unknown) => {
      toast("error", toFailure(error).message);
    });
  }
}
