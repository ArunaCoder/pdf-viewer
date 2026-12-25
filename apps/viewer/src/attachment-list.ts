// A lista de anexos como dado: o filtro, a ordem, as pastas e a seleção. Funções puras: a
// suíte do Vitest as cobre.

import type { Excerpt } from "./find-results";
import { typeLabel } from "./format";
import type { Attachment } from "./ipc";
import { plain } from "./typeahead";

export const SORT_NAMES = {
  document: "Ordem do documento",
  name: "Nome",
  type: "Tipo",
  size: "Tamanho, maior primeiro",
  modified: "Modificação, mais recente primeiro",
} as const;

export type Sort = keyof typeof SORT_NAMES;

/** O que a busca no conteúdo diz do anexo, na linha dele. */
export interface RowHit {
  text: string;
  /** A página da primeira ocorrência, em PDF. */
  page: number | null;
  /** O trecho dela; `null` quando o termo não apareceu no conteúdo. */
  excerpt: Excerpt | null;
}

/** O que a busca no conteúdo diz de cada anexo, pelo id. */
export type ContentHits = ReadonlyMap<number, RowHit>;

export type ListRow =
  | { kind: "folder"; path: string[]; count: number }
  /** `hit` só enquanto se busca também no conteúdo. */
  | { kind: "attachment"; attachment: Attachment; hit: RowHit | null };

const collator = new Intl.Collator("pt-BR", { numeric: true, sensitivity: "base" });

/**
 * As linhas da lista: os anexos que têm no nome, na descrição, no tipo ou na pasta todas as
 * palavras de `query`, na ordem pedida, e cada pasta com os dela embaixo. Os que não estão em
 * pasta nenhuma vêm primeiro. Com `hits`, entram também os que têm o termo no conteúdo.
 */
export function listRows(
  attachments: readonly Attachment[],
  { query, sort, hits = null }: { query: string; sort: Sort; hits?: ContentHits | null },
): ListRow[] {
  const words = plain(query).split(/\s+/).filter(Boolean);
  const found = attachments.filter((attachment) => {
    if (hits?.get(attachment.id)?.excerpt) return true;
    const text = searchable(attachment);
    return words.every((word) => text.includes(word));
  });
  const folders = new Map<string, Attachment[]>();
  for (const attachment of found) {
    const key = JSON.stringify(attachment.folder);
    const siblings = folders.get(key);
    if (siblings) siblings.push(attachment);
    else folders.set(key, [attachment]);
  }
  return [...folders.values()]
    .sort((a, b) => comparePaths(a[0]?.folder ?? [], b[0]?.folder ?? []))
    .flatMap((inside) => folderRows(sorted(inside, sort), hits));
}

function searchable(attachment: Attachment): string {
  const { name, description, folder } = attachment;
  return plain([name, description ?? "", typeLabel(attachment), ...folder].join("\n"));
}

function folderRows(attachments: Attachment[], hits: ContentHits | null): ListRow[] {
  const rows = attachments.map(
    (attachment): ListRow => ({
      kind: "attachment",
      attachment,
      hit: hits?.get(attachment.id) ?? null,
    }),
  );
  const path = attachments[0]?.folder ?? [];
  if (path.length === 0) return rows;
  return [{ kind: "folder", path, count: attachments.length }, ...rows];
}

/** A pasta de fora vem antes das que estão dentro dela. */
function comparePaths(a: string[], b: string[]): number {
  const differs = a.findIndex((name, level) => collator.compare(name, b[level] ?? "") !== 0);
  if (differs < 0) return a.length - b.length;
  const other = b[differs];
  return other === undefined ? 1 : collator.compare(a[differs] ?? "", other);
}

function sorted(attachments: Attachment[], sort: Sort): Attachment[] {
  const byName = (a: Attachment, b: Attachment): number => collator.compare(a.name, b.name);
  switch (sort) {
    case "document":
      return attachments;
    case "name":
      return attachments.sort(byName);
    case "type":
      return attachments.sort(
        (a, b) => collator.compare(typeLabel(a), typeLabel(b)) || byName(a, b),
      );
    case "size":
      return attachments.sort(largestFirst(({ declaredSize }) => declaredSize));
    case "modified":
      return attachments.sort(largestFirst(({ modified }) => timeOf(modified)));
  }
}

/** Do maior valor para o menor; o que o PDF não diz fica no fim. */
function largestFirst(
  amount: (attachment: Attachment) => number | null,
): (a: Attachment, b: Attachment) => number {
  return (a, b) => {
    const [first, second] = [amount(a) ?? -Infinity, amount(b) ?? -Infinity];
    return first === second ? collator.compare(a.name, b.name) : second > first ? 1 : -1;
  };
}

function timeOf(iso: string | null): number | null {
  const time = iso === null ? Number.NaN : Date.parse(iso);
  return Number.isNaN(time) ? null : time;
}

/**
 * A seleção depois de marcar, ou desmarcar, o anexo `to`; com `from`, muda também tudo o que
 * está entre os dois em `shown`, os anexos à vista na ordem em que aparecem.
 */
export function selectRange(
  selected: ReadonlySet<number>,
  shown: readonly number[],
  { from, to, on }: { from: number | null; to: number; on: boolean },
): Set<number> {
  const end = shown.indexOf(to);
  const start = from === null ? -1 : shown.indexOf(from);
  const range = start < 0 ? [to] : shown.slice(Math.min(start, end), Math.max(start, end) + 1);
  return selectAll(selected, range, on);
}

/** A seleção depois de marcar, ou desmarcar, todos os de `ids`. */
export function selectAll(
  selected: ReadonlySet<number>,
  ids: readonly number[],
  on: boolean,
): Set<number> {
  const next = new Set(selected);
  for (const id of ids) {
    if (on) next.add(id);
    else next.delete(id);
  }
  return next;
}

const number = new Intl.NumberFormat("pt-BR");

/** O que o painel diz da lista: quantos o filtro mostra e quantos estão selecionados. */
export function listStatus({
  total,
  shown,
  selected,
  hidden,
}: {
  total: number;
  shown: number;
  selected: number;
  /** Quantos dos selecionados o filtro esconde. */
  hidden: number;
}): string {
  const parts: string[] = [];
  if (shown < total) parts.push(`${number.format(shown)} de ${number.format(total)}`);
  if (selected > 0) {
    const chosen = `${number.format(selected)} ${selected === 1 ? "selecionado" : "selecionados"}`;
    parts.push(hidden > 0 ? `${chosen}, ${number.format(hidden)} fora do filtro` : chosen);
  }
  return parts.join(" · ");
}
