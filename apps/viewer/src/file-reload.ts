// O documento aberto cujo arquivo outro programa mudou: perceber, e mostrar a versão nova na
// mesma página.
//
// A regra é não interromper e não perder nada. Sem alteração por salvar e sem ninguém no meio
// de alguma coisa, a aba se recarrega sozinha; nos outros casos, uma faixa avisa, e quem decide
// é a pessoa. O arquivo que sumiu com a unidade não é mudança: a leitura segue como estava.

import { ask } from "./dialogs";
import type { DocumentView } from "./document-view";
import { type DocumentInfo, fileOnDisk, reloadDocument, toFailure } from "./ipc";
import { isTypingTarget } from "./typing-target";
import { hasLayer, toast } from "./ui";

/** De quanto em quanto tempo se confere o arquivo da aba à vista, em ms. */
const EVERY_MS = 5_000;

/** Quanto a mudança tem de durar para o arquivo ser tido como pronto, em ms. */
const SETTLE_MS = 1_000;

/** A revisão do documento em que a pessoa não mexeu. */
const UNTOUCHED = 0;

/** O que a recarga pede à casca. */
export interface ReloadHost {
  /** As abas que estão na tela. */
  shown(): readonly DocumentView[];
  includes(view: DocumentView): boolean;
  /** A aba do documento `info`: a que ele já tem, ou uma nova, escondida e fora da faixa. */
  prepare(info: DocumentInfo): DocumentView;
  /** Põe `next` no lugar de `old`, e se desfaz dela. */
  swap(old: DocumentView, next: DocumentView): void;
  /** Desfaz-se da aba que não chegou à faixa. */
  discard(view: DocumentView): void;
}

/** Uma mudança vista no arquivo de uma aba. */
interface Change {
  version: string;
  /** A pessoa já soube dela, ou a aba já tentou se recarregar. */
  handled: boolean;
}

export class FileReload {
  private readonly checking = new WeakSet<DocumentView>();
  private readonly changes = new WeakMap<DocumentView, Change>();
  private readonly reloading = new WeakSet<DocumentView>();
  /** Como tirar da tela o último aviso de cada arquivo recarregado. */
  private readonly told = new Map<string, () => void>();

  constructor(private readonly host: ReloadHost) {}

  start(): void {
    window.addEventListener("focus", () => void this.check());
    window.setInterval(() => void this.check(), EVERY_MS);
  }

  /** Confere os arquivos das abas à vista, e só os delas. */
  async check(): Promise<void> {
    if (document.hidden) return;
    await Promise.all(this.host.shown().map((view) => this.checkOne(view)));
  }

  /** Uma consulta de cada vez por arquivo: a unidade que não responde leva muitos segundos para
   * dizer isso, e não segura a outra aba. */
  private async checkOne(view: DocumentView): Promise<void> {
    if (this.checking.has(view) || !view.state.loaded) return;
    if (view.info.path === null || view.saver.saving || this.reloading.has(view)) return;
    this.checking.add(view);
    try {
      await this.look(view);
    } catch {
      // A próxima consulta tenta de novo.
    } finally {
      this.checking.delete(view);
    }
  }

  private async look(view: DocumentView): Promise<void> {
    const known = this.changes.get(view);
    const found = await fileOnDisk(view.info.id, known?.version ?? null);
    if (found.state === "same") this.forget(view);
    if (found.state !== "changed" || !this.host.includes(view)) return;
    if (known?.version !== found.version) {
      // O outro programa pode estar no meio da gravação: só vale a mudança que parou.
      this.changes.set(view, { version: found.version, handled: false });
      window.setTimeout(() => void this.check(), SETTLE_MS);
      return;
    }
    if (known.handled) return;
    known.handled = true;
    // A alteração que foi só para uma cópia também conta: ela ainda pode ir ao original.
    if (view.saver.canSave || isInUse(view)) {
      view.fileNotice.show();
      return;
    }
    try {
      await this.replace(view);
    } catch (error) {
      const failure = toFailure(error);
      // Quem gravava ainda não soltou o arquivo: a próxima consulta tenta outra vez.
      if (failure.code === "file_in_use") known.handled = false;
      else this.tellFailure(view, failure.message);
    }
  }

  /** Se há uma mudança por resolver na aba, ou uma troca em curso. */
  concerns(view: DocumentView): boolean {
    return this.changes.has(view) || this.reloading.has(view);
  }

  private forget(view: DocumentView): void {
    this.changes.delete(view);
    view.fileNotice.hide();
  }

  /** O pedido da pessoa: mostrar o arquivo como ele está agora. */
  async reload(view: DocumentView): Promise<void> {
    if (this.reloading.has(view)) return;
    const { name } = view.info;
    try {
      const found = await fileOnDisk(view.info.id, null);
      if (found.state === "away") {
        // O que está fora de alcance falha ao abrir, com o motivo. Se a unidade voltou bem
        // agora, a aba em que se mexeu fica com a faixa: ninguém disse que aquilo podia ir.
        await this.replace(view, UNTOUCHED);
      } else if (found.state === "changed") {
        if (await this.mayDiscard(view)) await this.replace(view);
      } else if (view.failed) {
        view.retry();
      } else {
        this.forget(view);
        const alone = view.info.path === null;
        toast(
          "info",
          alone
            ? `${name} veio de um anexo: não há arquivo dele no disco para recarregar.`
            : `${name} não mudou no disco.`,
        );
      }
    } catch (error) {
      toast("error", `${name}: ${toFailure(error).message}`);
    }
  }

  /** Se o que há por salvar pode ir embora: não há nada, foi para uma cópia, ou a pessoa quis. */
  private async mayDiscard(view: DocumentView): Promise<boolean> {
    // O desenho ou o texto a meio também é alteração.
    await view.annotator.finish();
    if (!view.saver.modified) return true;
    const answer = await ask({
      title: "Recarregar o documento?",
      subtitle: view.info.name,
      icon: "rotate-cw",
      text: [
        "O arquivo mudou no disco, e o que você preencheu, anotou ou alterou aqui ainda não foi salvo.",
        "Recarregar mostra a versão nova, sem as suas alterações. Para não as perder, salve antes uma cópia.",
      ],
      choices: [
        { label: "Recarregar sem salvar", value: "discard" as const },
        { label: "Salvar cópia…", value: "copy" as const, primary: true },
      ],
    });
    if (answer !== "copy") return answer === "discard";
    return (await view.saver.saveCopy()) === "saved" && !view.saver.modified;
  }

  /** Troca a aba pela do arquivo como ele está agora, se ela ainda estiver em `revision`. */
  private async replace(view: DocumentView, revision = view.saver.revision): Promise<void> {
    this.reloading.add(view);
    try {
      const info = await reloadDocument(view.info.id);
      if (info) await this.exchange(view, info, revision);
    } finally {
      this.reloading.delete(view);
    }
  }

  /**
   * Mostra, no lugar da aba `old`, o documento `info`, que é o mesmo arquivo como ele está
   * agora. A aba nova se abre escondida: se ela não abrir, ou se a pessoa mexer na antiga
   * enquanto isso, é a antiga que fica.
   */
  async put(old: DocumentView, info: DocumentInfo): Promise<void> {
    this.reloading.add(old);
    try {
      await this.exchange(old, info, old.saver.revision);
    } finally {
      this.reloading.delete(old);
    }
  }

  private async exchange(old: DocumentView, info: DocumentInfo, revision: number): Promise<void> {
    const next = this.host.prepare({ ...info, view: old.currentReading() ?? old.info.view });
    if (!this.host.includes(next)) next.inherit(old);
    const failure = await next.opened();
    // O que se escreve ou desenha agora passa a contar; a alteração já contada não se interrompe.
    if (this.host.includes(old) && old.saver.revision === revision) await old.annotator.finish();
    if (!this.host.includes(old)) {
      if (!this.host.includes(next)) this.host.discard(next);
      return;
    }
    if (failure !== null || old.saver.revision !== revision || old.saver.saving) {
      if (!this.host.includes(next)) this.host.discard(next);
      if (failure === null) old.fileNotice.show();
      else this.tellFailure(old, failure);
      return;
    }
    next.continueFrom(old.currentReading());
    this.host.swap(old, next);
    const file = info.path ?? info.name;
    this.told.get(file)?.();
    this.told.set(file, toast("info", `${info.name} mudou no disco e foi atualizado aqui.`));
  }

  private tellFailure(view: DocumentView, message: string): void {
    toast(
      "warning",
      `${view.info.name} mudou no disco, mas a versão nova não abriu. ${message} Você continua vendo a anterior.`,
    );
  }
}

/** Se trocar o documento agora tiraria a pessoa do meio de alguma coisa. */
function isInUse(view: DocumentView): boolean {
  const selection = document.getSelection();
  return (
    hasLayer() ||
    isTypingTarget(document.activeElement) ||
    view.state.annotating ||
    view.engaged ||
    view.state.find.query !== "" ||
    (selection !== null && !selection.isCollapsed && view.root.contains(selection.anchorNode))
  );
}
