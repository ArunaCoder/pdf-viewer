// O texto dos anexos, lido um por vez e guardado enquanto o documento está aberto: quem ajusta
// o que digitou não espera a leitura de novo. Fica só na memória.

import { type Breathe, createBreather } from "./breather";
import {
  type Attachment,
  type IpcErrorCode,
  IpcFailure,
  searchableBytes,
  searchableDocument,
  verifyAttachment,
} from "./ipc";
import { type Limits, PdfTextReader, until } from "./pdf-text";
import { type Reading, type Refusal, Refused, readDocument, readText } from "./searchable-text";

/** Quanto se espera por um anexo; mil páginas de texto levam uns vinte segundos. */
const EACH_MS = 120_000;

/** O texto que se guarda, somados os anexos; o que não couber é lido de novo a cada busca. */
const MAX_KEPT_CHARS = 32_000_000;

/** O que pode dar certo numa segunda vez, e por isso a pessoa pode pedir de novo. */
const RETRIABLE: ReadonlySet<Refusal> = new Set(["time", "budget", "stopped", "failed"]);

/** A falha do Rust, dita como motivo. */
const REASONS: Partial<Record<IpcErrorCode, Refusal>> = {
  attachment_too_large: "too_large",
  search_budget_spent: "budget",
  attachment_undecodable: "damaged",
  malformed_document: "damaged",
  unsupported_document: "damaged",
  protected_document: "protected",
};

interface Work {
  id: number;
  reading: Promise<Reading>;
  cancel: AbortController;
  expire: AbortController;
}

/** O número da última busca; o Rust soma por ele o que cada uma extrai. */
let searches = 0;

/** Se vale a pena tentar de novo o que terminou assim. */
export function canRetry(result: Reading | Refusal): boolean {
  if (typeof result === "string") return RETRIABLE.has(result);
  return result.gaps.some(({ kind }) => kind === "unfinished");
}

export class AttachmentReader {
  private readonly pdf = new PdfTextReader();
  private readonly kept = new Map<number, Reading | Refusal>();
  private keptChars = 0;
  private current: Work | null = null;
  /** Termina quando a leitura anterior solta de fato o que usava, ainda que ninguém a espere. */
  private idle: Promise<unknown> = Promise.resolve();
  private search = 0;
  private patience = 1;

  constructor(private readonly documentId: number) {}

  /** Uma busca nova: o Rust recomeça a conta do que se extrai. */
  startSearch(): void {
    searches += 1;
    this.search = searches;
  }

  /** Dá aos anexos que ficaram sem tempo mais uma chance, e mais comprida. */
  retry(): void {
    this.patience = 5;
    for (const [id, result] of this.kept) {
      if (canRetry(result)) this.forget(id, result);
    }
  }

  /** Os anexos na ordem em que a resposta vem antes: o já lido, o que está sendo, o resto. */
  soonestFirst(attachments: readonly Attachment[]): Attachment[] {
    const rank = ({ id }: Attachment): number =>
      this.kept.has(id) ? 0 : this.current?.id === id ? 1 : 2;
    return attachments.toSorted((a, b) => rank(a) - rank(b));
  }

  has(id: number): boolean {
    return this.kept.has(id);
  }

  /** O texto do anexo; falha com `Refused` quando não há dele o que buscar. */
  read(attachment: Attachment): Promise<Reading> {
    const { id } = attachment;
    const kept = this.kept.get(id);
    if (typeof kept === "string") return Promise.reject(new Refused(kept));
    if (kept) return Promise.resolve(kept);
    if (this.current?.id === id) return this.current.reading;
    const cancel = new AbortController();
    const expire = new AbortController();
    const reading = this.idle.then(() =>
      this.extract(attachment, { cancelled: cancel.signal, expired: expire.signal }, () =>
        expire.abort(),
      ),
    );
    const work = { id, reading, cancel, expire };
    this.current = work;
    this.idle = reading
      .then(
        (result) => this.keep(id, result),
        (error: unknown) => {
          if (error instanceof Refused && error.reason !== "budget") this.keep(id, error.reason);
        },
      )
      .finally(() => {
        if (this.current === work) this.current = null;
      });
    return reading;
  }

  /** Abandona a leitura em curso: ela não serve a mais ninguém. */
  cancel(): void {
    this.current?.cancel.abort();
    this.current = null;
    this.pdf.close();
  }

  /** O tempo da busca acabou: da leitura em curso, vale o que já se leu. */
  expire(): void {
    this.current?.expire.abort();
  }

  /** Solta o que só serve durante a busca; o texto lido fica. */
  rest(): void {
    if (this.current === null) this.pdf.close();
  }

  private async extract(
    attachment: Attachment,
    limits: Limits,
    expire: () => void,
  ): Promise<Reading> {
    const timer = window.setTimeout(expire, EACH_MS * this.patience);
    try {
      const reading = await this.contentOf(attachment, limits);
      limits.cancelled.throwIfAborted();
      // Quem extraiu já conferiu, e aqui só responde.
      const { status } = await verifyAttachment(this.documentId, attachment.id);
      if (status !== "damaged") return reading;
      return { ...reading, gaps: [{ kind: "damaged" }, ...reading.gaps] };
    } catch (error) {
      limits.cancelled.throwIfAborted();
      if (error instanceof Refused) throw error;
      if (limits.expired.aborted) throw new Refused("time");
      throw new Refused((error instanceof IpcFailure && REASONS[error.code]) || "failed");
    } finally {
      window.clearTimeout(timer);
    }
  }

  private async contentOf(attachment: Attachment, limits: Limits): Promise<Reading> {
    const { documentId, search } = this;
    limits.cancelled.throwIfAborted();
    // O Rust não para no meio de uma extração, que tem teto; o prazo só deixa de esperar por ela.
    const inTime = <T>(answer: Promise<T>): Promise<T> => until(limits.expired, answer);
    const bytes = () => inTime(searchableBytes(documentId, attachment.id, search));
    switch (attachment.kind) {
      case "image":
        throw new Refused("image");
      case "other":
        throw new Refused("unsupported");
      case "document":
        return readDocument(await inTime(searchableDocument(documentId, attachment.id, search)));
      case "pdf":
        return this.pdf.read(await bytes(), limits);
      case "text":
        return readText(attachment, await bytes(), breatheWithin(limits));
    }
  }

  private keep(id: number, result: Reading | Refusal): void {
    const chars = charsOf(result);
    if (this.keptChars + chars > MAX_KEPT_CHARS) return;
    this.kept.set(id, result);
    this.keptChars += chars;
  }

  private forget(id: number, result: Reading | Refusal): void {
    this.kept.delete(id);
    this.keptChars -= charsOf(result);
  }
}

function charsOf(result: Reading | Refusal): number {
  if (typeof result === "string") return 0;
  return result.pages.reduce((sum, { length }) => sum + length, 0);
}

function breatheWithin({ cancelled, expired }: Limits): Breathe {
  const breathe = createBreather();
  return async () => {
    await breathe();
    cancelled.throwIfAborted();
    if (expired.aborted) throw new Refused("time");
  };
}
