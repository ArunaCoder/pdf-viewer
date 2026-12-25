// O que se diz das assinaturas. Quem apura é o Rust; aqui cada resposta dele vira uma frase, e a
// régua é a dele: só "valid" se diz conferida sem ressalva, e o que não se pôde conferir se diz
// assim, com o motivo.

import { countLabel, formatIsoDate, formatIsoDay } from "./format";
import type { IconName } from "./icons";
import type {
  Signature,
  SignatureCheck,
  SignatureListing,
  SignerCertificate,
  VerifiedListing,
  VerifiedSignature,
} from "./ipc";

/** O que se sabe das assinaturas: a lista, ou que não deu para lê-las. */
export type SignatureReading = SignatureListing | "unreadable";

export type Level = SignatureCheck["level"];

/** Uma linha com ícone; o ícone repete o que o texto diz. */
export interface Note {
  icon: IconName;
  level: Level;
  text: string;
}

export const LEVEL_ICONS: Record<Level, IconName> = {
  good: "shield-check",
  caution: "shield-alert",
  bad: "alert",
  unknown: "info",
};

const note = (level: Level, text: string): Note => ({ icon: LEVEL_ICONS[level], level, text });

export const MAY_HAVE_MORE =
  "Parte do arquivo está danificada, e pode haver outras assinaturas que não foi possível ler.";

/** O que a conferência não cobre. Vale para todas, e a tela diz sempre. */
export const LIMITS =
  "A conferência é feita neste computador, sem usar a rede. Por isso o Violeta não verificou se algum certificado foi cancelado (revogado) por quem o emitiu. A data de cada assinatura é a que o arquivo declara.";

// ── A faixa ─────────────────────────────────────────────────────────────────

const isTimestamp = ({ kind }: Signature): boolean => kind === "timestamp";

/** `2 assinaturas digitais e 1 carimbo de tempo`. */
function counted(signatures: readonly Signature[]): string {
  const stamps = signatures.filter(isTimestamp).length;
  const others = signatures.length - stamps;
  return [
    others > 0 ? countLabel(others, "assinatura digital", "assinaturas digitais") : null,
    stamps > 0 ? countLabel(stamps, "carimbo de tempo", "carimbos de tempo") : null,
  ]
    .filter((part) => part !== null)
    .join(" e ");
}

const withMissing = (text: string, incomplete: boolean): string =>
  incomplete ? `${text} ${MAY_HAVE_MORE}` : text;

/** O texto da faixa antes de conferir; `null` quando não há o que avisar. */
export function noticeText(reading: SignatureReading): string | null {
  if (reading === "unreadable")
    return "Este documento parece ter assinatura digital, mas não foi possível lê-la.";
  const { signatures, incomplete } = reading;
  if (signatures.length === 0) return null;
  const changed = signatures.some(({ coverage }) => coverage === "changed_after")
    ? " e foi alterado depois"
    : "";
  return withMissing(
    `Este documento tem ${counted(signatures)}${changed}. A validade ainda não foi conferida.`,
    incomplete,
  );
}

/** Do pior para o melhor: o que a faixa mostra é o pior. */
const WORST_FIRST: readonly Level[] = ["bad", "unknown", "caution", "good"];

const LEVEL_COUNTS: Record<Level, readonly [one: string, many: string]> = {
  bad: ["é inválida", "são inválidas"],
  unknown: ["não pôde ser conferida", "não puderam ser conferidas"],
  caution: ["confere com ressalva", "conferem com ressalva"],
  good: ["confere", "conferem"],
};

/** O texto da faixa depois de conferir. */
export function verifiedNotice({ signatures, incomplete }: VerifiedListing): Note {
  const [first] = signatures;
  if (!first) return note("unknown", MAY_HAVE_MORE);
  const levels = signatures.map(({ check }) => check.level);
  // A assinatura que não se leu pode não valer, e "tudo confere" seria demais.
  const weights: Level[] = incomplete ? [...levels, "caution"] : levels;
  const worst = WORST_FIRST.find((level) => weights.includes(level)) ?? "unknown";
  if (signatures.length === 1) return note(worst, withMissing(verdictNote(first).text, incomplete));
  const parts = WORST_FIRST.map((level) => {
    const count = levels.filter((other) => other === level).length;
    return count > 0 ? countLabel(count, ...LEVEL_COUNTS[level]) : null;
  }).filter((part) => part !== null);
  return note(
    worst,
    withMissing(`Este documento tem ${counted(signatures)}: ${parts.join(", ")}.`, incomplete),
  );
}

// ── Cada assinatura ─────────────────────────────────────────────────────────

const VERDICTS: Record<SignatureCheck["verdict"], string> = {
  valid: "Assinatura conferida: o documento não mudou desde que foi assinado.",
  later_additions: "A assinatura confere, mas o documento recebeu acréscimos depois dela.",
  changed_after:
    "O conteúdo assinado confere, mas o documento foi alterado depois desta assinatura.",
  unconfirmed_signer: "O conteúdo assinado confere, mas não foi possível confirmar quem assinou.",
  out_of_date:
    "O conteúdo assinado confere, mas há um problema com o prazo do certificado de quem assinou.",
  refused_signer: "Assinatura inválida: o Windows recusa o certificado de quem assinou.",
  altered: "Assinatura inválida: o conteúdo mudou depois de assinado.",
  mismatched:
    "Assinatura inválida: ou o conteúdo mudou depois de assinado, ou ela não foi feita com o certificado que a acompanha.",
  unchecked: "Não foi possível conferir esta assinatura.",
};

const CHAINS: Record<NonNullable<SignerCertificate["authority"]>, string> = {
  icp_brasil: "da cadeia da ICP-Brasil",
  gov_br: "da cadeia do gov.br",
};

/** Quem responde pelo certificado da assinatura que vale: a raiz do Windows, ou a do app. */
function backing({ trust, authority }: SignerCertificate): string {
  if (trust === "trusted") return "o Windows reconhece quem emitiu o certificado";
  return authority === null
    ? "o Violeta reconhece quem emitiu o certificado"
    : `o certificado é ${CHAINS[authority]}`;
}

/** O veredito numa frase. */
export function verdictNote(signature: VerifiedSignature): Note {
  const { verdict, level, certificate } = signature.check;
  if (verdict === "valid" && certificate)
    return note(
      level,
      `Assinatura conferida: o documento não mudou desde que foi assinado, e ${backing(certificate)}.`,
    );
  if (verdict === "unchecked" && isTimestamp(signature))
    return note(level, "O Violeta não confere carimbos de tempo.");
  return note(level, VERDICTS[verdict]);
}

const REASONS: Record<NonNullable<SignatureCheck["reason"]>, string> = {
  other_format: "O formato dela não é um dos que o Violeta confere.",
  unsound_range: "Não há certeza de que parte do arquivo foi assinada.",
  malformed:
    "Os dados da assinatura estão incompletos, fora do padrão ou numa forma que admite mais de uma leitura.",
  no_certificate: "O arquivo não traz o certificado de quem assinou.",
  weak_algorithm:
    "Ela usa um método ou uma chave antigos, que já não garantem que o conteúdo é o mesmo.",
  unsupported_algorithm: "Ela usa um método que o Violeta não sabe conferir.",
  timed_out: "A conferência demorou demais e foi interrompida.",
  unavailable: "O Windows não conseguiu fazer a conferência.",
};

/** Se o conteúdo é o que foi assinado. */
export function contentNote({ kind, check }: VerifiedSignature): Note {
  switch (check.content) {
    case "intact":
      return note("good", "É o que foi assinado.");
    case "altered":
      return note("bad", "Não é o que foi assinado: algo mudou no trecho que ela abrange.");
    case "mismatched":
      return note(
        "bad",
        "Nada garante que é o que foi assinado: a assinatura não bate com ele e com o certificado que a acompanha.",
      );
    case "unchecked":
      return note(
        "unknown",
        check.reason === "other_format" && kind === "timestamp"
          ? "Um carimbo de tempo atesta uma data, e não quem assinou."
          : REASONS[check.reason ?? "malformed"],
      );
  }
}

/** Em que cada cadeia difere da outra, pela Lei 14.063/2020 (art. 4º) e pelo que o governo diz da sua. */
const KINDS: Record<NonNullable<SignerCertificate["authority"]>, string> = {
  icp_brasil: "É a da assinatura qualificada, na Lei 14.063/2020.",
  gov_br:
    "O governo classifica essa assinatura como avançada; a qualificada, na Lei 14.063/2020, é a da ICP-Brasil.",
};

const TRUST: Record<SignerCertificate["trust"], readonly [level: Level, text: string]> = {
  trusted: ["good", "O Windows reconhece quem o emitiu"],
  recognized: ["good", "Reconhecido pelo Violeta"],
  unknown_issuer: [
    "caution",
    "Nem o Windows nem o Violeta reconhecem quem o emitiu. Isso não quer dizer que a assinatura é falsa: muitas da ICP-Brasil não trazem no arquivo os certificados que ligam o emissor à raiz dela, e nenhum dos dois os busca na rede. O validador oficial, em validar.iti.gov.br, confere as da ICP-Brasil e as do gov.br.",
  ],
  self_signed: [
    "caution",
    "O próprio titular o emitiu, e ninguém confirma que o nome é verdadeiro.",
  ],
  not_for_signing: ["caution", "Ele foi emitido para outra finalidade, e não para assinar."],
  weak_algorithm: [
    "caution",
    "Ele depende de um método ou de uma chave antigos, que já não garantem de quem ele é.",
  ],
  blocked: [
    "bad",
    "O Windows o recusa: ele, ou o de quem o emitiu, consta como cancelado ou não confiável neste computador.",
  ],
  rejected: ["caution", "Há um defeito no caminho entre ele e quem o emitiu."],
  unchecked: ["unknown", "Não deu para conferir quem o emitiu."],
};

/** Se se reconhece o emissor, quem o reconhece e, se for brasileira, de que cadeia ele é. */
export function trustNote({ certificate }: SignatureCheck): Note {
  if (certificate === null) return note("unknown", "Não foi conferido.");
  const { trust, authority } = certificate;
  const [level, text] = TRUST[trust];
  if (!isConfirmed(certificate)) return note(level, text);
  return note(
    level,
    authority === null ? `${text}.` : `${text}: é ${CHAINS[authority]}. ${KINDS[authority]}`,
  );
}

/** Se o nome no certificado é mesmo o de quem assinou. */
const isConfirmed = ({ trust }: SignerCertificate): boolean =>
  trust === "trusted" || trust === "recognized";

/** Se o certificado estava no prazo, hoje e na data declarada. */
export function periodNote({ period, declaredDate, ...dates }: SignerCertificate): Note {
  const from = formatIsoDay(dates.notBefore);
  const to = formatIsoDay(dates.notAfter);
  const today = {
    current: `Vale de ${from} a ${to}.`,
    expired: `Venceu em ${to}.`,
    not_yet_valid: `Só começa a valer em ${from}.`,
  }[period];
  const signing = {
    in_period: period === "current" ? "" : " Na data declarada da assinatura, estava no prazo.",
    out_of_period: " Na data declarada da assinatura, estava fora do prazo.",
    in_future: " A data declarada da assinatura ainda não chegou.",
  };
  const isFine = period === "current" && (declaredDate === null || declaredDate === "in_period");
  return note(
    isFine ? "good" : "caution",
    `${today}${declaredDate === null ? "" : signing[declaredDate]}`,
  );
}

const CHANGES: Record<SignatureCheck["changes"], readonly [level: Level, text: string]> = {
  none: ["good", "Nada foi acrescentado ao arquivo."],
  covered_by_later: [
    "caution",
    "O arquivo recebeu acréscimos, que uma assinatura seguinte abrange.",
  ],
  covered_by_unchecked: [
    "caution",
    "O arquivo recebeu acréscimos. A assinatura seguinte, que os abrange, não pôde ser conferida.",
  ],
  uncovered: [
    "caution",
    "O arquivo recebeu acréscimos que nenhuma assinatura válida abrange. Podem ser dados que o programa de assinar grava, ou algo que muda o que se vê: o Violeta não distingue um caso do outro.",
  ],
  inside: ["caution", "Há conteúdo no arquivo que ela não abrange."],
};

/** O que veio depois da assinatura. */
export function changesNote({ changes }: SignatureCheck): Note {
  return note(...CHANGES[changes]);
}

// ── O nome e o que o arquivo declara ────────────────────────────────────────

/** O nome que o arquivo declara, ou o que dá para dizer sem ele. */
export function signerLabel(signature: Signature): string {
  if (signature.signer !== null) return signature.signer;
  return isTimestamp(signature) ? "Carimbo de tempo" : "Assinante não informado no arquivo";
}

export interface SignerName {
  name: string;
  /** De onde o nome vem, para ninguém tomar o que se declara pelo que se conferiu. */
  source: string | null;
}

/** De quem é a assinatura, e de onde se sabe. O nome conferido é o do certificado. */
export function signerName(signature: Signature & { check?: SignatureCheck }): SignerName {
  const certificate = signature.check?.certificate;
  if (certificate?.subject) {
    return {
      name: certificate.subject,
      source: isConfirmed(certificate)
        ? "Nome conferido no certificado"
        : "Nome que está no certificado, sem confirmação",
    };
  }
  return {
    name: signerLabel(signature),
    source: signature.signer === null ? null : "Nome declarado pelo arquivo, sem confirmação",
  };
}

/** O que só o arquivo declara, em nome e valor. */
export function declaredRows(
  signature: Signature & { check?: SignatureCheck },
): Array<[string, string]> {
  const { name } = signerName(signature);
  // A falta da data se diz, para ninguém a supor. A do carimbo de tempo está nele, e não se lê.
  const missingDate = isTimestamp(signature) ? null : "Não encontrada";
  const rows: Array<[string, string | null]> = [
    ["Nome declarado", signature.signer === name ? null : signature.signer],
    ["Data declarada", formatIsoDate(signature.signedAt) ?? missingDate],
    ["Motivo declarado", signature.reason],
    ["Local declarado", signature.location],
  ];
  return rows.filter((row): row is [string, string] => row[1] !== null);
}
