// O que dizer a quem vai extrair páginas ou juntar PDFs: por que não dá, quando não dá, e o
// que o arquivo novo muda ou perde. É só texto, sem pdf.js nem DOM; os fatos vêm de
// `factsOf` (`assembly.ts`).

import { countLabel, formatBytes } from "./format";

/** O que um PDF tem que importa ao arquivo novo feito dele. */
export interface PdfFacts {
  pages: number;
  /** Tem senha ou restrição do autor. */
  encrypted: boolean;
  /** O autor deixa montar outro arquivo com as páginas. */
  canAssemble: boolean;
  /** O autor deixa imprimir, e sem baixar a qualidade. */
  canPrint: boolean;
  /** O formulário só existe no Adobe Acrobat: as páginas são um aviso no lugar dele. */
  dynamicForm: boolean;
  /** Tem campos de formulário. */
  fields: boolean;
  /** O documento traz programas, em geral os cálculos do formulário. */
  scripts: boolean;
  signed: boolean;
  /** Quantos arquivos estão anexados ao documento; os dos clipes são das páginas deles. */
  attachments: number;
  outline: boolean;
  /** O documento numera as páginas de outro jeito que 1, 2, 3… */
  ownNumbers: boolean;
  /** Tem conteúdo em camadas que ele mesmo manda esconder. */
  hiddenLayers: boolean;
}

const DYNAMIC_FORM =
  "Este PDF é um formulário dinâmico, que só o Adobe Acrobat mostra: no lugar dele, as páginas trazem um aviso, e é o aviso que iria para o arquivo novo.";

/** Por que não se extraem páginas do documento; `null` quando se extraem. */
export function extractionRefusal(facts: PdfFacts): string | null {
  if (facts.dynamicForm) return DYNAMIC_FORM;
  if (!facts.canAssemble) {
    return "Quem criou este PDF não permite tirar páginas dele. Se você precisa de uma parte, peça ao autor uma versão liberada.";
  }
  return null;
}

/**
 * Por que o documento não entra num arquivo reunido; `null` quando entra. O reunido nasce sem
 * proteção nenhuma, e por isso não recebe o que o autor não deixa imprimir livremente.
 */
export function joinRefusal(facts: PdfFacts): string | null {
  if (facts.dynamicForm) return DYNAMIC_FORM;
  if (!facts.canAssemble) return "O autor não permite usar as páginas deste PDF em outro arquivo.";
  if (!facts.canPrint) {
    return "O autor restringe a impressão deste PDF, e o arquivo reunido perderia a restrição.";
  }
  return null;
}

/** O que muda no arquivo com `count` páginas do documento, aberto ou não com senha. */
export function extractionNotes(facts: PdfFacts, count: number, hasPassword: boolean): string[] {
  const notes: string[] = [];
  if (facts.signed) notes.push("As assinaturas digitais não valem fora do original: elas não vão.");
  if (facts.attachments > 0) {
    notes.push(
      facts.attachments === 1
        ? "O anexo do documento vai junto."
        : `Os ${facts.attachments} anexos do documento vão junto, todos.`,
    );
  }
  if (facts.outline && count < facts.pages) {
    notes.push("O sumário fica só com os itens destas páginas.");
  }
  if (facts.ownNumbers) {
    notes.push("Os números que o documento dá às páginas recomeçam do primeiro.");
  }
  if (facts.scripts) notes.push(SCRIPTS);
  if (facts.hiddenLayers) notes.push("O que o documento esconde em camadas passa a aparecer.");
  if (facts.encrypted) {
    notes.push(
      hasPassword
        ? "O arquivo novo abre com a mesma senha."
        : "O arquivo novo mantém as restrições do autor.",
    );
  }
  return notes;
}

const SCRIPTS = "Os cálculos automáticos do formulário podem deixar de funcionar.";

/** O que muda no arquivo que reúne os documentos de `all`. */
export function joinNotes(all: readonly PdfFacts[]): string[] {
  const some = (test: (facts: PdfFacts) => boolean): boolean => all.some(test);
  const notes: string[] = [];
  if (some(({ signed }) => signed)) {
    notes.push("As assinaturas digitais não valem fora dos originais: elas não vão.");
  }
  if (some(({ encrypted }) => encrypted)) {
    notes.push("O arquivo reunido não pede senha nem leva as restrições dos originais.");
  }
  if (all.filter(({ fields }) => fields).length > 1) {
    notes.push("Campos de formulário com o mesmo nome em mais de um arquivo viram um campo só.");
  }
  if (some(({ scripts }) => scripts)) notes.push(SCRIPTS);
  if (some(({ hiddenLayers }) => hiddenLayers)) {
    notes.push("O que os documentos escondem em camadas passa a aparecer.");
  }
  if (some(({ ownNumbers }) => ownNumbers)) {
    notes.push("As páginas passam a ser numeradas de 1 em diante.");
  }
  return notes;
}

/** `O arquivo novo terá 5 páginas`. */
export function newFileSize(pages: number): string {
  return `O arquivo novo terá ${countLabel(pages, "página", "páginas")}`;
}

/** O que se sabe de um arquivo da lista dos que vão ser reunidos. */
export type JoinState =
  | { kind: "reading" }
  /** Falta a senha, ou a que se deu estava errada. */
  | { kind: "locked"; wasWrong: boolean }
  | { kind: "ready"; facts: PdfFacts }
  /** Não entra no arquivo reunido, e por quê. */
  | { kind: "refused"; reason: string };

/** Quanto os arquivos reunidos podem somar: o pdf.js tem todos na memória, e mais o novo. */
export const MAX_JOIN_BYTES = 512 * 1024 * 1024;

/** O que dizer da lista, e se ela já pode ser reunida. */
export function joinSummary(items: ReadonlyArray<{ size: number; state: JoinState }>): {
  text: string;
  isReady: boolean;
} {
  const wait = (text: string) => ({ text, isReady: false });
  const has = (kind: JoinState["kind"]): boolean => items.some(({ state }) => state.kind === kind);
  if (items.length === 0) return wait("");
  if (has("refused")) return wait("Tire da lista o que não pode entrar no arquivo novo.");
  if (has("locked")) return wait("Falta a senha para ler os arquivos protegidos.");
  if (items.length === 1) return wait("Adicione ao menos mais um PDF.");
  if (has("reading")) return wait("Lendo os arquivos…");
  const size = items.reduce((sum, item) => sum + item.size, 0);
  if (size > MAX_JOIN_BYTES) {
    return wait(
      `Os arquivos somam ${formatBytes(size)}, e o limite é de ${formatBytes(MAX_JOIN_BYTES)}. Tire algum da lista.`,
    );
  }
  const pages = readyFacts(items).reduce((sum, facts) => sum + facts.pages, 0);
  return { text: `${newFileSize(pages)}, de ${items.length} arquivos.`, isReady: true };
}

/** Os fatos dos arquivos já lidos que podem entrar. */
export function readyFacts(items: ReadonlyArray<{ state: JoinState }>): PdfFacts[] {
  return items.flatMap(({ state }) => (state.kind === "ready" ? [state.facts] : []));
}
