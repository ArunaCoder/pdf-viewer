// Salvar o que a pessoa fez sobre o documento — o formulário preenchido e, pelo mesmo
// caminho, as anotações: tudo o que o pdf.js guarda no `annotationStorage`.
//
// O pdf.js gera o arquivo novo acrescentando ao original, e o Rust confere e grava
// (`src-tauri/src/saving.rs`). Aqui se sabe o que está por salvar, se fazem as perguntas e
// se escolhe entre o arquivo original e uma cópia.

import { error as logError } from "@tauri-apps/plugin-log";

import { ask } from "./dialogs";
import {
  acknowledgeClose,
  closeWindow,
  type DocumentInfo,
  type IpcErrorCode,
  type SavedFile,
  saveDocument,
  saveDocumentCopy,
  saveEditedCopy,
  setUnsaved,
  toFailure,
} from "./ipc";
import { savedToast } from "./saved-notice";
import { type Progress, showProgress, toast, withProgress } from "./ui";

/** O que se usa do `PDFDocumentProxy`, para os testes o imitarem. */
export interface EditablePdf {
  readonly annotationStorage: { resetModified(): void };
  saveDocument(): Promise<Uint8Array>;
}

export type SaveOutcome = "saved" | "cancelled" | "failed";

/** O que se sabe das assinaturas do documento; `unknown` é o que não deu para ler. */
export type SignedState = "signed" | "unsigned" | "unknown";

export interface SaverHost {
  /** `modified` ou `saving` mudou. */
  changed(): void;
  /** O arquivo do documento foi regravado. */
  written(): void;
  /** Se o documento é assinado, quando já se souber. */
  signed(): Promise<SignedState>;
  /**
   * Põe no documento o que a pessoa ainda está escrevendo ou desenhando nele; `null` quando já
   * está tudo lá.
   */
  finishEditing(): Promise<void> | null;
  /** Se o que o pdf.js guarda para gravar está como veio do arquivo. */
  untouched(): boolean;
}

/** As falhas de gravar no original que uma cópia em outro lugar contorna. */
const COPY_SOLVES: ReadonlySet<IpcErrorCode> = new Set<IpcErrorCode>([
  "file_changed",
  "read_only_file",
  "access_denied",
  "file_not_found",
  "file_in_use",
  "disk_full",
  "read_only_location",
  "location_unavailable",
  "io",
]);

interface Edited {
  bytes: Uint8Array;
  /** Quantas alterações havia quando o arquivo foi gerado: as seguintes não estão nele. */
  mark: number;
}

/** O arquivo gerado, e o que o Rust respondeu ao gravá-lo. */
interface Written<T> {
  edited: Edited;
  result: T;
}

const SAVING = "Salvando…";

export class DocumentSaver {
  private pdf: EditablePdf | null = null;
  /** O que o `annotationStorage` recebe agora veio do próprio arquivo, e não da pessoa. */
  private loading = false;
  private running: Promise<SaveOutcome> | null = null;
  /** A gravação em curso é a de uma cópia que a pessoa pediu. */
  private copying = false;
  /** Já há uma gravação esperando a que está em curso: um pedido a mais vai nela. */
  private queued = false;
  /** O fechamento está perguntando ou gravando. */
  private closing = false;
  /** Há alteração que não está em arquivo nenhum. */
  private unsaved = false;
  /** Há alteração que o arquivo original ainda não tem — uma cópia não a leva para lá. */
  private originalIsBehind = false;
  /** O arquivo original já recebeu alterações desta sessão. */
  private originalWasWritten = false;
  private changes = 0;
  private notified: Promise<void> = Promise.resolve();
  private signedAccepted = false;

  constructor(
    private readonly info: DocumentInfo,
    private readonly host: SaverHost,
  ) {}

  /** Se fechar agora perderia alguma coisa. */
  get modified(): boolean {
    return this.unsaved;
  }

  get saving(): boolean {
    return this.running !== null;
  }

  /** Cresce a cada alteração: dois valores iguais são o mesmo documento. */
  get revision(): number {
    return this.changes;
  }

  /** Se há o que salvar: alteração por salvar, ou uma que está só numa cópia. */
  get canSave(): boolean {
    return this.unsaved || this.goesToOriginal;
  }

  /** Se salvar é gravar no arquivo original: há o que levar a ele, e ele existe. */
  private get goesToOriginal(): boolean {
    return this.originalIsBehind && this.info.path !== null;
  }

  /** Passa a acompanhar o documento carregado. */
  attach(pdf: EditablePdf): void {
    this.pdf = pdf;
    // O pdf.js tipa os dois como `null`, o valor inicial deles.
    Object.assign(pdf.annotationStorage, {
      onSetModified: () => {
        if (!this.loading) this.touch();
      },
      onResetModified: () => this.settleIfUntouched(),
    });
  }

  detach(): void {
    if (this.pdf)
      Object.assign(this.pdf.annotationStorage, { onSetModified: null, onResetModified: null });
    this.pdf = null;
  }

  /**
   * O documento mudou. O `annotationStorage` avisa sozinho do campo preenchido e da anotação
   * nova; do que ele não percebe — mover ou redimensionar uma que já estava guardada —, quem
   * mexe avisa por aqui.
   */
  touch(): void {
    this.changes += 1;
    this.originalIsBehind = true;
    this.setUnsavedState(true);
  }

  /** Algo foi desfeito: é uma alteração como as outras, ou a volta ao documento original. */
  undone(): void {
    this.touch();
    this.settleIfUntouched();
  }

  /**
   * Faz `work` sem que o que ele guarda no `annotationStorage` conte como alteração: são as
   * anotações que o arquivo já tinha, carregadas para poder editá-las.
   */
  quietly(work: () => void): void {
    this.loading = true;
    try {
      work();
    } finally {
      this.loading = false;
      // O `annotationStorage` só avisa da primeira alteração desde a última limpeza, e a
      // próxima ainda está por vir.
      this.pdf?.annotationStorage.resetModified();
    }
  }

  /** Sem alteração nenhuma e sem nada gravado, o documento voltou ao que era. */
  private settleIfUntouched(): void {
    if (this.hasChanges || this.originalWasWritten) return;
    this.originalIsBehind = false;
    this.setUnsavedState(false);
  }

  private get hasChanges(): boolean {
    return this.pdf !== null && !this.host.untouched();
  }

  /** Se o documento está na tela diferente do arquivo que o Rust leu ao abri-lo. */
  get differsFromFile(): boolean {
    return this.hasChanges || this.originalWasWritten;
  }

  /**
   * O Ctrl+S: grava no arquivo original o que falta nele; sem isso a fazer, salva cópia.
   *
   * Pedido no meio de uma gravação, espera por ela e grava de novo o que ela não levou.
   */
  save(): Promise<SaveOutcome> {
    const current = this.running;
    if (current === null) return this.run(() => this.saveOriginalOrCopy());
    if (this.queued) return current;
    this.queued = true;
    const afterCopy = this.copying;
    return this.run(async () => {
      const outcome = await current;
      this.queued = false;
      // O que a pessoa respondeu na gravação em curso vale também para este pedido.
      const missing = afterCopy ? this.canSave : outcome === "saved" && this.unsaved;
      return missing ? this.saveOriginalOrCopy() : outcome;
    });
  }

  /** O Ctrl+Shift+S: grava onde a pessoa escolher, depois da gravação em curso, se houver. */
  async saveCopy(): Promise<SaveOutcome> {
    while (this.running) await this.running;
    this.copying = true;
    return this.run(() => this.copy()).finally(() => {
      this.copying = false;
    });
  }

  /**
   * Se o documento pode ser fechado: sem nada por salvar, com tudo salvo agora ou com a
   * perda aceita pela pessoa.
   */
  async confirmClose(): Promise<boolean> {
    await this.host.finishEditing();
    while (this.running) await this.running;
    if (!this.unsaved) return true;
    // A pergunta já está na tela, vinda de outro gesto: é ela que decide.
    if (this.closing) return false;
    this.closing = true;
    try {
      let answer = await this.askToSave();
      while (answer === "save") {
        if ((await this.save()) !== "saved") return false;
        if (!this.unsaved) return true;
        // Dá para digitar enquanto se grava, e isso também tem de ir. No original, vai sem
        // perguntar de novo; a cópia pede um lugar, e abrir o seletor outra vez pede um motivo.
        if (!this.goesToOriginal) answer = await this.askToSave();
      }
      return answer === "discard";
    } finally {
      this.closing = false;
    }
  }

  private askToSave(): Promise<"save" | "discard" | null> {
    const fromAttachment = this.info.path === null;
    return ask({
      title: "Salvar as alterações?",
      subtitle: this.info.name,
      icon: "save",
      text: [
        "O que você preencheu ou alterou neste documento ainda não foi salvo. Se fechar sem salvar, isso se perde.",
        ...(fromAttachment
          ? [
              "O documento veio de um anexo: as alterações vão para uma cópia, no lugar que você escolher.",
            ]
          : []),
      ],
      choices: [
        { label: "Não salvar", value: "discard" },
        { label: fromAttachment ? "Salvar cópia…" : "Salvar", value: "save", primary: true },
      ],
    });
  }

  private run(work: () => Promise<SaveOutcome>): Promise<SaveOutcome> {
    // Sem nada a esperar, o arquivo é gerado já: o que se fizer daqui em diante é outra alteração.
    const editing = this.host.finishEditing();
    const running = (editing === null ? work() : editing.then(work)).finally(() => {
      // A gravação que esperava por esta já tomou o lugar dela.
      if (this.running === running) this.running = null;
      this.host.changed();
    });
    this.running = running;
    this.host.changed();
    return running;
  }

  private async saveOriginalOrCopy(): Promise<SaveOutcome> {
    if (!this.goesToOriginal) return this.copy();
    const target = await this.originalOrCopyOfSigned();
    if (target === null) return "cancelled";
    return target === "copy" ? this.copy() : this.original();
  }

  /** Num documento assinado, gravar no original pede confirmação — uma vez por documento. */
  private async originalOrCopyOfSigned(): Promise<"original" | "copy" | null> {
    if (this.signedAccepted) return "original";
    const signed = await this.host.signed();
    if (signed === "unsigned") return "original";
    const answer = await ask({
      title: signed === "signed" ? "Este documento é assinado" : "Este documento parece assinado",
      subtitle: this.info.name,
      icon: "signature",
      text: [
        "Salvar no arquivo original mantém a assinatura digital dentro dele, mas os leitores de PDF passam a avisar que o documento foi alterado depois de assinado.",
        "Para deixar o original como está, salve uma cópia.",
      ],
      choices: [
        { label: "Salvar no original", value: "original" as const },
        { label: "Salvar cópia…", value: "copy" as const, primary: true },
      ],
    });
    if (answer === "original") this.signedAccepted = true;
    return answer;
  }

  private async original(): Promise<SaveOutcome> {
    let written: Written<SavedFile> | null;
    try {
      written = await this.write((bytes) => saveDocument(this.info.id, bytes));
    } catch (error) {
      return this.offerCopy(error);
    }
    if (written === null) return "failed";
    this.wroteOriginal(written.edited);
    this.announceSaved();
    return "saved";
  }

  /** O aviso de que está tudo salvo — e só então: o que ficou de fora é dito, ou já vai. */
  private announceSaved(): void {
    if (!this.unsaved) {
      toast("success", `Alterações salvas em ${this.info.name}.`);
    } else if (!this.queued && !this.closing) {
      toast(
        "warning",
        `${this.info.name} foi salvo, menos o que você alterou durante a gravação. Salve de novo para incluir.`,
      );
    }
  }

  private wroteOriginal(edited: Edited): void {
    this.originalWasWritten = true;
    this.originalIsBehind = this.changes !== edited.mark;
    this.info.size = edited.bytes.byteLength;
    this.settle(edited.mark);
    this.host.written();
  }

  private async offerCopy(error: unknown): Promise<SaveOutcome> {
    const failure = toFailure(error);
    if (!COPY_SOLVES.has(failure.code)) {
      toast("error", failure.message);
      return "failed";
    }
    const answer = await ask({
      title: "Não foi possível salvar no original",
      subtitle: this.info.name,
      icon: "alert",
      text: [
        failure.message,
        "O arquivo original ficou como estava. Suas alterações continuam aqui: salve-as numa cópia para não as perder.",
      ],
      choices: [{ label: "Salvar cópia…", value: "copy", primary: true }],
    });
    return answer === "copy" ? this.copy() : "failed";
  }

  private async copy(): Promise<SaveOutcome> {
    // Sem alteração nenhuma, a cópia é a dos bytes que o Rust já tem.
    const untouched = !this.differsFromFile;
    let written: { edited: Edited | null; result: SavedFile | null } | null;
    try {
      written = untouched
        ? {
            edited: null,
            result: await withProgress(SAVING, saveDocumentCopy(this.info.id)),
          }
        : await this.write((bytes) => saveEditedCopy(this.info.id, bytes));
    } catch (error) {
      toast("error", toFailure(error).message);
      return "failed";
    }
    if (written === null) return "failed";
    const { edited, result: saved } = written;
    if (saved === null) return "cancelled";
    // Escolhido no seletor o próprio arquivo do documento, a "cópia" foi para o original.
    if (edited && saved.original) {
      this.wroteOriginal(edited);
      this.announceSaved();
      return "saved";
    }
    if (edited) this.settle(edited.mark);
    savedToast("success", `Cópia salva em ${saved.path}`, saved.place);
    return "saved";
  }

  /**
   * Gera o arquivo com as alterações de agora e o entrega a `send`, com o andamento à vista se
   * demorar. `null` se não deu para gerá-lo; a falha de gravar é de quem chama.
   */
  private write<T>(send: (bytes: Uint8Array) => Promise<T>): Promise<Written<T> | null> {
    const work = async (): Promise<Written<T> | null> => {
      const edited = await this.editedBytes();
      return edited && { edited, result: await send(edited.bytes) };
    };
    return withProgress(SAVING, work());
  }

  /** O documento com as alterações de agora; `null` se o pdf.js não conseguiu gerá-lo. */
  private async editedBytes(): Promise<Edited | null> {
    if (!this.pdf) return null;
    try {
      const generating = this.pdf.saveDocument();
      // O `annotationStorage` só avisa da primeira alteração desde a última limpeza. Limpo
      // aqui, ele avisa do que se digitar enquanto o arquivo é gerado e gravado, que não vai
      // nele e continua por salvar.
      this.pdf.annotationStorage.resetModified();
      const mark = this.changes;
      return { bytes: await generating, mark };
    } catch {
      toast("error", "Não foi possível gerar o arquivo com as suas alterações.");
      return null;
    }
  }

  /** As alterações até `mark` estão num arquivo. */
  private settle(mark: number): void {
    if (this.changes === mark) this.setUnsavedState(false);
  }

  private setUnsavedState(unsaved: boolean): void {
    if (this.unsaved === unsaved) return;
    this.unsaved = unsaved;
    this.notifyRust();
    this.host.changed();
  }

  /**
   * É pelo aviso que o Rust sabe se fechar a janela pede pergunta. Um espera o outro: o Rust
   * atende as chamadas em paralelo, e um aviso velho não pode valer sobre o novo.
   */
  private notifyRust(): void {
    this.notified = this.notified
      .then(() => setUnsaved(this.info.id, this.unsaved))
      .catch((error: unknown) => {
        void logError(`could not report unsaved changes: ${String(error)}`);
      });
  }
}

/** Uma aba, no que o fechamento da janela precisa dela. */
export interface ClosableView {
  readonly saver: DocumentSaver;
}

/**
 * O fechamento da janela com alterações por salvar: pergunta documento a documento, a começar
 * pelo que está na tela, e, com todos resolvidos, manda fechar. Cancelar em qualquer um deixa
 * tudo aberto.
 */
export class WindowCloser<View extends ClosableView> {
  private closing = false;
  /** A pessoa pediu para fechar outra vez, com o fechamento já em curso. */
  private insisted = false;
  /** O andamento na tela, depois que a pessoa escolheu esperar pelo que está sendo gravado. */
  private waiting: Progress | null = null;

  constructor(
    private readonly views: () => readonly View[],
    private readonly active: () => View | null,
    private readonly activate: (view: View) => void,
  ) {}

  /** `finish` é o que fecha: a janela, ou o app inteiro, para se atualizar. */
  async run(finish = closeWindow): Promise<void> {
    // Antes de qualquer pergunta: é o que diz ao Rust que o webview está atendendo.
    await acknowledgeClose();
    if (this.closing) {
      this.insisted = true;
      return;
    }
    this.closing = true;
    // O que a pessoa já decidiu perder, e em que estado do documento: o que ela alterar
    // depois, enquanto outro é gravado, é outra pergunta.
    const decided = new Map<View, number>();
    try {
      let again = true;
      while (again) {
        again = (await this.resolveUnsaved(decided)) && (await this.closeOrWait(finish));
      }
    } catch (error) {
      toast("error", toFailure(error).message);
    } finally {
      this.waiting?.end();
      this.waiting = null;
      this.closing = false;
    }
  }

  /** Se a pessoa resolveu todos os documentos com alteração por salvar. */
  private async resolveUnsaved(decided: Map<View, number>): Promise<boolean> {
    for (let view = this.pending(decided); view; view = this.pending(decided)) {
      if (view !== this.active()) this.activate(view);
      if (!(await view.saver.confirmClose())) return false;
      decided.set(view, view.saver.revision);
    }
    return true;
  }

  /**
   * Fecha com `finish`. Devolve se é preciso tentar de novo: com algo sendo gravado, o Rust
   * espera um pouco e diz como ficou, e nesse meio-tempo a pessoa pode ter alterado um documento.
   */
  private async closeOrWait(finish: typeof closeWindow): Promise<boolean> {
    const outcome = await finish(false);
    if (outcome.state === "retry") return true;
    if (outcome.state !== "writing") return false;
    if (this.waiting && !this.insisted) return true;
    this.insisted = false;
    this.waiting?.end();
    const answer = await this.askAboutWriting(outcome.names);
    if (answer === "interrupt") await finish(true);
    if (answer !== "wait") return false;
    this.waiting = showProgress(
      `Gravando ${outcome.names.join(", ")}. A janela fecha quando terminar.`,
    );
    return true;
  }

  private askAboutWriting(names: string[]): Promise<"interrupt" | "wait" | null> {
    return ask({
      title: "Ainda há arquivos sendo gravados",
      subtitle: names.join(", "),
      icon: "save",
      text: ["Fechar agora interrompe a gravação, e o que ainda não terminou não fica no disco."],
      choices: [
        { label: "Fechar agora", value: "interrupt" },
        { label: "Esperar e fechar", value: "wait", primary: true },
      ],
    });
  }

  /**
   * O próximo documento a perguntar. O da tela primeiro: se ele já está com uma pergunta
   * aberta, é ela que se responde, sem outra por cima.
   */
  private pending(decided: ReadonlyMap<View, number>): View | undefined {
    const unsaved = this.views().filter(
      (view) => view.saver.modified && decided.get(view) !== view.saver.revision,
    );
    return unsaved.find((view) => view === this.active()) ?? unsaved[0];
  }
}
