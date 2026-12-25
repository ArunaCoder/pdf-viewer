// O que os diálogos de extrair páginas e de juntar PDFs têm em comum: a espera no lugar do
// formulário, a gravação do arquivo novo e o aviso de como ela terminou.

import { error as logError } from "@tauri-apps/plugin-log";

import { el } from "./dom";
import { IpcFailure, type NewFile, openNewFile, type PageOrigin, saveNewFile } from "./ipc";
import { savedToast } from "./saved-notice";
import { button, type Modal, toast } from "./ui";

/**
 * Uma falha que já diz à pessoa o que aconteceu. Cita arquivos dela, e por isso o log leva a
 * causa, e não a mensagem.
 */
export class ExplainedFailure extends Error {
  constructor(message: string, cause: unknown) {
    super(message, { cause });
  }
}

/** O texto em espera de um diálogo. */
export function waitingNote(text: string): HTMLElement {
  return el("p", { class: "form-waiting", attrs: { role: "status" } }, [
    el("span", { class: "spinner" }),
    el("span", { text }),
  ]);
}

/** Troca o diálogo por uma explicação, que se fecha com o botão. */
export function explain({ body, footer, close }: Modal, text: string): void {
  const ok = button({ label: "Entendi", variant: "primary", onClick: close });
  body.replaceChildren(el("p", { class: "modal-text", text, attrs: { role: "alert" } }));
  footer.replaceChildren(ok);
  ok.focus();
}

/** Os avisos do que muda no arquivo novo; some quando não há nenhum. */
export function notesBox(id: string): { root: HTMLElement; show: (notes: string[]) => void } {
  const list = el("ul", {});
  const root = el("div", { class: "form-notice", attrs: { id } }, [
    el("strong", { text: "No arquivo novo:" }),
    list,
  ]);
  return {
    root,
    show: (notes) => {
      root.hidden = notes.length === 0;
      list.replaceChildren(...notes.map((text) => el("li", { text })));
    },
  };
}

export interface Assembly {
  /** Monta o arquivo; para quando o sinal avisa. */
  build: (signal: AbortSignal) => Promise<Uint8Array>;
  origins: PageOrigin[];
  /** O trecho extraído, para o nome sugerido. */
  pages?: string;
  /** O aviso de que deu certo. */
  done: (path: string) => string;
  /** Onde o formulário diz o que deu errado. */
  problem: HTMLElement;
}

/**
 * Monta o arquivo e o grava onde a pessoa escolher, com a espera no lugar do formulário.
 * Fechar o diálogo interrompe a montagem. Se a pessoa desiste no seletor, ou se algo falha, o
 * formulário volta como estava, e diz o que falhou.
 */
export async function assembleAndSave(dialog: Modal, assembly: Assembly): Promise<void> {
  assembly.problem.textContent = "";
  const leaving = new AbortController();
  void dialog.closed.then(() => leaving.abort());
  const restore = showWaiting(dialog);
  let problem = "";
  let isBuilt = false;
  try {
    const bytes = await assembly.build(leaving.signal);
    leaving.signal.throwIfAborted();
    isBuilt = true;
    const saved = await saveNewFile(bytes, assembly.origins, assembly.pages);
    if (saved !== null) {
      dialog.close();
      savedToast("success", assembly.done(saved.path), saved.place, {
        label: "Abrir",
        run: () => void openSaved(saved),
      });
    }
  } catch (error) {
    // Quem fechou durante a montagem desistiu dela: o que quer que tenha falhado não importa.
    if (leaving.signal.aborted && !isBuilt) return;
    const cause = error instanceof ExplainedFailure ? error.cause : error;
    void logError(`could not assemble a new file: ${String(cause)}`);
    problem = problemOf(error);
  }
  if (dialog.dialog.open) {
    restore();
    assembly.problem.textContent = problem;
    if (problem !== "") assembly.problem.scrollIntoView({ block: "nearest" });
  } else if (problem !== "") {
    // Fechado enquanto o Rust gravava: não há mais formulário onde dizer.
    toast("error", problem);
  }
}

function problemOf(error: unknown): string {
  return error instanceof IpcFailure || error instanceof ExplainedFailure
    ? error.message
    : "Não foi possível montar o arquivo novo: o PDF pode estar danificado ou ser grande demais.";
}

async function openSaved({ id }: NewFile): Promise<void> {
  try {
    await openNewFile(id);
  } catch (error) {
    toast("error", problemOf(error));
  }
}

/** Põe a espera no diálogo; o que se devolve traz o formulário de volta, com o foco dele. */
function showWaiting({ body, footer, close }: Modal): () => void {
  const scrolled = body.scrollTop;
  const form = [...body.childNodes];
  const buttons = [...footer.childNodes];
  const focused = document.activeElement;
  const cancel = button({ label: "Cancelar", onClick: close });
  body.replaceChildren(waitingNote("Montando o arquivo novo…"));
  footer.replaceChildren(cancel);
  cancel.focus();
  return () => {
    body.replaceChildren(...form);
    footer.replaceChildren(...buttons);
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
    body.scrollTop = scrolled;
  };
}
