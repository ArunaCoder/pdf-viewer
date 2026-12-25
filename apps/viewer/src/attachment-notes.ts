// O que o visualizador diz de um anexo. O veredito — pode abrir, confere, está danificado —
// vem do núcleo; aqui ele só vira texto. Funções puras: a suíte do Vitest as cobre.

import { countLabel, formatBytes } from "./format";
import type {
  Attachment,
  AttachmentListing,
  Integrity,
  OpenRisk,
  SavedAttachment,
  SavedBatch,
  SavedReport,
} from "./ipc";

/** Um aviso pronto para a notificação. */
export interface Notice {
  kind: "success" | "warning";
  text: string;
}

/** Quantos nomes um aviso lista antes de resumir o resto. */
const MAX_LISTED_NAMES = 5;

const UNMARKED =
  "A pasta de destino não guarda a marca de arquivo da internet, e o Windows não vai avisar antes de abrir.";

/** Vários nomes numa frase: `a, b e mais 3`. */
export function nameList(names: string[]): string {
  const rest = names.length - MAX_LISTED_NAMES;
  const listed = names.slice(0, MAX_LISTED_NAMES).join(", ");
  return rest > 0 ? `${listed} e mais ${rest}` : listed;
}

/**
 * O que a conferência do anexo diz, e se é motivo de alerta. O valor que confere não vira
 * elogio: quem montou o PDF escreveu o arquivo e também o valor contra o qual ele é
 * conferido.
 */
export function integrityNote(verdict: Integrity): { suspect: boolean; text: string } {
  switch (verdict.status) {
    case "checksum_matches":
      return {
        suspect: false,
        text: "O conteúdo confere com o código de verificação (MD5) que o PDF declara. Isso não diz quem fez o arquivo nem se ele é seguro.",
      };
    case "size_matches":
      return {
        suspect: false,
        text: "O tamanho confere com o que o PDF declara. O conteúdo não pôde ser conferido, porque o PDF não traz um código de verificação.",
      };
    case "not_declared":
      return {
        suspect: false,
        text: "O PDF não declara tamanho nem código de verificação, e não há com que conferir este arquivo.",
      };
    case "size_mismatch":
      return { suspect: true, text: sizeMismatch(verdict.declared, verdict.actual) };
    case "checksum_mismatch":
      return {
        suspect: true,
        text: "O conteúdo não confere com o código de verificação (MD5) que o PDF declara: ele pode ter sido danificado ou alterado.",
      };
    case "damaged":
      return {
        suspect: true,
        text: "O arquivo está danificado dentro do PDF. Só uma parte pôde ser recuperada, e ela pode não abrir ou vir incompleta.",
      };
  }
}

function sizeMismatch(declared: number, actual: number): string {
  const rounded = [formatBytes(declared), formatBytes(actual)];
  // Dois tamanhos vizinhos arredondam para o mesmo texto, e a frase se contradiria.
  const [said, real] =
    rounded[0] === rounded[1] ? [`${declared} bytes`, `${actual} bytes`] : rounded;
  return `O PDF declara ${said}, e o arquivo tem ${real}: ele pode estar incompleto ou ter sido alterado.`;
}

const RISKS: Record<OpenRisk, { type: string; reason: string }> = {
  web_page: {
    type: "Página da web",
    reason:
      "Ela abre no navegador, onde pode buscar conteúdo na internet ou imitar um site conhecido para pedir senhas.",
  },
  archive: {
    type: "Arquivo compactado",
    reason: "Ele pode trazer outros arquivos dentro, inclusive programas.",
  },
  office: {
    type: "Documento do Office em formato antigo",
    reason:
      "Ele pode trazer macros, que são pequenos programas dentro do documento. Se o Office perguntar, não habilite o conteúdo sem ter certeza da origem.",
  },
  windows_feature: {
    type: "Convite de assistência remota ou cartão de contato",
    reason:
      "O convite deixa outra pessoa ver ou controlar este computador, e o cartão pode ter um link que abre um programa.",
  },
};

/** O tipo e o motivo da pergunta que se faz antes de abrir. */
export function riskNote(risk: OpenRisk): { type: string; reason: string } {
  return RISKS[risk];
}

/** O que o núcleo recusa abrir, dito onde não cabe o porquê. */
export const RUNS_CODE = "Pode executar código";

/** Se o app se recusa a abrir o anexo. */
export function isBlocked(attachment: Attachment): boolean {
  return attachment.open.verdict === "blocked";
}

/** Os nomes que o padrão do PDF dá à relação do anexo com o documento. */
const RELATIONSHIPS = new Map([
  ["Source", "Arquivo de origem"],
  ["Data", "Dados do documento"],
  ["Alternative", "Versão alternativa"],
  ["Supplement", "Complemento"],
  ["EncryptedPayload", "Conteúdo criptografado"],
  ["FormData", "Dados do formulário"],
  ["Schema", "Esquema dos dados"],
]);

/** A relação do anexo com o documento; a que o padrão não conhece fica como o autor escreveu. */
export function relationshipLabel(relationship: string | null): string | null {
  if (relationship === null || relationship === "Unspecified") return null;
  return RELATIONSHIPS.get(relationship) ?? relationship;
}

/** O aviso depois de salvar um anexo. */
export function savedNotice(attachment: Attachment, saved: SavedAttachment): Notice {
  const { suspect, text } = integrityNote(saved.integrity);
  const warnings: string[] = [];
  if (suspect) warnings.push(text);
  if (isBlocked(attachment)) {
    warnings.push("Este tipo de arquivo pode executar código: verifique-o antes de abrir.");
  }
  if (!saved.marked && attachment.open.verdict !== "free") warnings.push(UNMARKED);
  return notice(`Anexo salvo em ${saved.path}`, warnings);
}

/** O aviso depois de salvar vários. */
export function batchNotice(batch: SavedBatch): Notice {
  const warnings: string[] = [];
  if (batch.failed.length > 0) {
    const names = nameList(batch.failed.map((failure) => failure.name));
    warnings.push(`Não foi possível salvar: ${names}.`);
  }
  if (batch.suspect.length > 0) {
    warnings.push(`Danificados ou diferentes do que o PDF declara: ${nameList(batch.suspect)}.`);
  }
  if (batch.unmarked > 0) warnings.push(UNMARKED);
  const saved =
    batch.saved === 0
      ? "Nenhum anexo foi salvo"
      : `${countLabel(batch.saved, "anexo salvo", "anexos salvos")} em ${batch.folder}`;
  const skipped = countLabel(
    batch.skipped,
    "arquivo que pode executar código ficou de fora",
    "arquivos que podem executar código ficaram de fora",
  );
  return notice(batch.skipped > 0 ? `${saved}; ${skipped}` : saved, warnings);
}

/** O aviso depois de salvar a relação dos anexos. */
export function reportNotice(report: SavedReport): Notice {
  const warnings: string[] = [];
  if (report.unread.length > 0) {
    warnings.push(`Sem SHA-256, com o motivo na relação: ${nameList(report.unread)}.`);
  }
  if (report.incomplete) {
    warnings.push(
      "Ela pode estar incompleta: parte da estrutura do PDF não pôde ser lida, e ele pode ter mais anexos.",
    );
  }
  const listed = countLabel(report.listed, "anexo", "anexos");
  return notice(`Relação de ${listed} salva em ${report.path}`, warnings);
}

/** O aviso depois de abrir `total` anexos PDF em abas, dos quais `opened` abriram. */
export function openedPdfsNotice(opened: number, total: number, suspect: string[]): Notice {
  const warnings =
    suspect.length > 0
      ? [`Danificados ou diferentes do que o PDF declara: ${nameList(suspect)}.`]
      : [];
  const count = countLabel(opened, "PDF aberto em aba", "PDFs abertos em abas");
  return notice(opened === total ? count : `${opened} de ${total} PDFs abertos em abas`, warnings);
}

function notice(text: string, warnings: string[]): Notice {
  if (warnings.length === 0) return { kind: "success", text };
  return { kind: "warning", text: `${text}. ${warnings.join(" ")}` };
}

/**
 * O que falta na lista, ou `null` quando ela foi lida inteira. A causa não se afirma: pode ser
 * dano no arquivo ou um PDF que pede para ser lido mais do que o app aceita.
 */
export function missingNote(listing: AttachmentListing): string | null {
  if (!listing.incomplete) return null;
  return listing.attachments.length === 0
    ? "Parte da estrutura do PDF não pôde ser lida, e ele pode ter anexos que não aparecem aqui."
    : "A lista pode estar incompleta: parte da estrutura do PDF não pôde ser lida, e ele pode ter mais anexos.";
}
