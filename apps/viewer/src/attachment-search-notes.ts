// O que a busca nos anexos diz: o andamento, o resultado e o que ficou de fora. Funções puras: a
// suíte do Vitest as cobre.
//
// "Não aparece em nenhum" só se diz quando todos foram lidos por inteiro. Em qualquer outro caso
// a frase conta o que se leu e o que não.

import type { RowHit } from "./attachment-list";
import type { Outcome } from "./attachment-search";
import type { Attachment, DocumentOmission } from "./ipc";
import type { Gap, Refusal } from "./searchable-text";

const number = new Intl.NumberFormat("pt-BR");
const list = new Intl.ListFormat("pt-BR", { type: "conjunction" });

const REFUSALS: Record<Refusal, string> = {
  image: "Imagem: o Violeta não lê o texto de imagens",
  unsupported: "Tipo de arquivo em que o Violeta não busca",
  protected: "Com senha",
  damaged: "Danificado: o conteúdo não pôde ser lido",
  too_large: "Grande demais para a busca",
  no_text: "Sem texto: em branco ou digitalizado",
  encoding: "Texto numa codificação que o Violeta não reconhece",
  dynamic_form: "Formulário que só outro programa abre",
  time: "O tempo da busca acabou antes dele",
  budget: "A busca chegou ao limite do que lê de uma vez",
  stopped: "A busca parou antes dele",
  failed: "A leitura falhou",
};

/** O que há numa parte que a prévia não mostra. Sem nome aqui, ela não tem texto. */
const LEFT_OUT: Partial<Record<DocumentOmission, string>> = {
  number: "números de itens",
  object: "objetos de outro programa",
  equation: "equações",
  symbol: "símbolos",
  field: "valores que o editor calcula",
  import: "trechos de outros arquivos",
  note_text: "notas",
  page_region: "cabeçalhos ou rodapés",
  comment: "comentários",
  hidden_text: "texto oculto",
  styles: "títulos, cabeçalhos e rodapés que dependem dos estilos",
};

function gapText(gap: Gap): string {
  switch (gap.kind) {
    case "damaged":
      return "danificado: só uma parte foi recuperada";
    case "truncated":
      return "comprido demais: só o começo foi buscado";
    case "unfinished":
      return `o tempo acabou: buscado até a página ${number.format(gap.read)} de ${number.format(gap.total)}`;
    case "textless_pages":
      return `${pagesOf(gap)} sem texto, em branco ou digitalizadas`;
    case "unreadable_pages":
      return `${pagesOf(gap)} não puderam ser lidas`;
    case "fields":
      return "campos preenchidos, comentários e carimbos não são buscados";
    case "nested":
      return "tem anexos dentro dele, que não foram buscados";
    case "left_out":
      return `não foram lidos: ${list.format(gap.what.map((kind) => LEFT_OUT[kind] ?? kind))}`;
    case "revisions":
      return "tem alterações não aceitas, e uma palavra alterada pode escapar";
    case "mixed_encoding":
      return "tem letras acentuadas que o Violeta não reconhece";
    case "coded_letters":
      return "tem letras escritas por código, como &ccedil;";
  }
}

function pagesOf({ pages, total }: { pages: number; total: number }): string {
  return `${number.format(pages)} de ${number.format(total)} páginas`;
}

/** O que a busca encontrou até agora, somado. */
export interface Tally {
  /** Quantos anexos há, com os que o PDF cita e não traz. */
  total: number;
  /** De quantos já se sabe o resultado. */
  settled: number;
  matches: number;
  /** Em quantos ela achou. */
  found: number;
  /** Quantos não foram buscados, e quantos só em parte. */
  unsearched: number;
  partial: number;
}

/** A soma de `outcomes`; `missing` são os arquivos que o PDF cita e cujo conteúdo não há. */
export function tally(outcomes: Iterable<Outcome>, missing: number): Tally {
  const sum = {
    total: missing,
    settled: missing,
    matches: 0,
    found: 0,
    unsearched: missing,
    partial: 0,
  };
  for (const outcome of outcomes) {
    sum.total += 1;
    if (outcome.kind !== "waiting") sum.settled += 1;
    if (outcome.kind === "refused") sum.unsearched += 1;
    if (outcome.kind !== "searched") continue;
    sum.matches += outcome.total;
    if (outcome.total > 0) sum.found += 1;
    if (outcome.gaps.length > 0) sum.partial += 1;
  }
  return sum;
}

function matchCount(count: number): string {
  return count === 1 ? "1 ocorrência" : `${number.format(count)} ocorrências`;
}

/** O andamento: "Buscando no conteúdo: 4 de 15 anexos. 12 ocorrências até agora." */
export function progressText({ total, settled, matches }: Tally): string {
  const soFar = matches > 0 ? ` ${matchCount(matches)} até agora.` : "";
  return `Buscando no conteúdo: ${number.format(settled)} de ${number.format(total)} anexos.${soFar}`;
}

/** O resultado da busca que terminou. `incomplete` é a lista de anexos que veio pela metade. */
export function summaryText(sum: Tally, incomplete: boolean): string {
  const { total, matches, found, unsearched, partial } = sum;
  const rest = restText(sum);
  const unlisted = incomplete ? " Pode haver anexos que não estão na lista." : "";
  if (found > 0) {
    const where = `em ${number.format(found)} dos ${number.format(total)} anexos`;
    return `${matchCount(matches)} no conteúdo, ${where}.${rest}${unlisted}`;
  }
  const read = total - unsearched;
  if (read === 0) return `O conteúdo de nenhum anexo pôde ser buscado.${unlisted}`;
  if (unsearched + partial === 0 && !incomplete) {
    return `Não aparece no conteúdo de nenhum dos ${number.format(total)} anexos.`;
  }
  const where =
    read === 1 ? "no único anexo buscado" : `nos ${number.format(read)} anexos buscados`;
  return `Não aparece ${where}.${rest}${unlisted}`;
}

/** O que falta saber: " 3 não foram buscados, e 1 só em parte." */
function restText({ unsearched, partial }: Tally): string {
  const parts: string[] = [];
  if (unsearched > 0) {
    const verb = unsearched === 1 ? "não foi buscado" : "não foram buscados";
    parts.push(`${number.format(unsearched)} ${verb}`);
  }
  if (partial > 0) {
    const verb = partial === 1 ? "foi buscado" : "foram buscados";
    const verbOnce = parts.length > 0 ? "" : `${verb} `;
    parts.push(`${number.format(partial)} ${verbOnce}só em parte`);
  }
  return parts.length > 0 ? ` ${parts.join(", e ")}.` : "";
}

/** Os anexos que não foram buscados, juntos pelo motivo, na ordem em que aparecem. */
export function refusalGroups(
  attachments: readonly Attachment[],
  outcomes: ReadonlyMap<number, Outcome>,
): Array<{ reason: string; attachments: Attachment[] }> {
  const groups = new Map<Refusal, Attachment[]>();
  for (const attachment of attachments) {
    const outcome = outcomes.get(attachment.id);
    if (outcome?.kind !== "refused") continue;
    const group = groups.get(outcome.reason);
    if (group) group.push(attachment);
    else groups.set(outcome.reason, [attachment]);
  }
  return [...groups].map(([reason, inside]) => ({
    reason: REFUSALS[reason],
    attachments: inside,
  }));
}

/** Os anexos buscados só em parte, cada um com o que faltou nele. */
export function partialNotes(
  attachments: readonly Attachment[],
  outcomes: ReadonlyMap<number, Outcome>,
): Array<{ attachment: Attachment; text: string }> {
  return attachments.flatMap((attachment) => {
    const outcome = outcomes.get(attachment.id);
    if (outcome?.kind !== "searched" || outcome.gaps.length === 0) return [];
    return [{ attachment, text: outcome.gaps.map(gapText).join("; ") }];
  });
}

/** O que a linha do anexo diz da busca; sem trecho, ele só está na lista pelo que não é conteúdo. */
export function rowHit(outcome: Outcome): RowHit {
  if (outcome.kind === "searched" && outcome.first) {
    return { text: matchCount(outcome.total), ...outcome.first };
  }
  const outside = "no nome ou nos dados do anexo";
  const certain = outcome.kind === "searched" && outcome.gaps.length === 0;
  const text = certain
    ? `Só ${outside}`
    : outcome.kind === "refused"
      ? `Achado ${outside}; conteúdo não buscado`
      : `Achado ${outside}`;
  return { text, page: null, excerpt: null };
}
