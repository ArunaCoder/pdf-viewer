import { describe, expect, it } from "vitest";

import type { Outcome } from "./attachment-search";
import {
  partialNotes,
  progressText,
  refusalGroups,
  rowHit,
  summaryText,
  type Tally,
  tally,
} from "./attachment-search-notes";
import type { Attachment } from "./ipc";
import type { Gap } from "./searchable-text";

const EXCERPT = { before: "o ", match: "limite", after: " global" };

const searched = (total: number, gaps: Gap[] = [], page: number | null = null): Outcome => ({
  kind: "searched",
  total,
  first: total > 0 ? { page, excerpt: EXCERPT } : null,
  gaps,
});

const refused: Outcome = { kind: "refused", reason: "protected" };

/** O que se diz no fim de uma busca com estes resultados. */
const summary = (outcomes: Outcome[], { missing = 0, incomplete = false } = {}): string =>
  summaryText(tally(outcomes, missing), incomplete);

function attachment(id: number, name: string): Attachment {
  return {
    id,
    name,
    fileName: name,
    description: null,
    mimeType: null,
    declaredSize: null,
    created: null,
    modified: null,
    hasChecksum: false,
    relationship: null,
    origin: { kind: "document" },
    folder: [],
    kind: "text",
    imageType: null,
    open: { verdict: "free" },
  };
}

describe("o resultado da busca", () => {
  it("só diz que não está em nenhum quando todos foram lidos por inteiro", () => {
    expect(summary([searched(0), searched(0), searched(0)])).toBe(
      "Não aparece no conteúdo de nenhum dos 3 anexos.",
    );
    const doubtful = [
      summary([searched(0), refused]),
      summary([searched(0), searched(0, [{ kind: "nested" }])]),
      summary([searched(0), searched(0)], { missing: 1 }),
      summary([searched(0), searched(0)], { incomplete: true }),
      summary([refused, refused]),
    ];
    for (const text of doubtful) expect(text).not.toContain("de nenhum dos");
    expect(doubtful).toEqual([
      "Não aparece no único anexo buscado. 1 não foi buscado.",
      "Não aparece nos 2 anexos buscados. 1 foi buscado só em parte.",
      "Não aparece nos 2 anexos buscados. 1 não foi buscado.",
      "Não aparece nos 2 anexos buscados. Pode haver anexos que não estão na lista.",
      "O conteúdo de nenhum anexo pôde ser buscado.",
    ]);
  });

  it("soma as ocorrências e diz em quantos, com o que falta saber", () => {
    expect(summary([searched(1), searched(0)])).toBe(
      "1 ocorrência no conteúdo, em 1 dos 2 anexos.",
    );
    expect(
      summary([searched(1200), searched(3, [{ kind: "fields" }]), refused, refused]),
      "o que falta aparece mesmo quando achou",
    ).toBe(
      "1.203 ocorrências no conteúdo, em 2 dos 4 anexos. 2 não foram buscados, e 1 só em parte.",
    );
  });

  it("conta o andamento, com o que já achou", () => {
    const sum = (outcomes: Outcome[]): Tally => tally(outcomes, 0);
    expect(progressText(sum([searched(0), { kind: "waiting" }]))).toBe(
      "Buscando no conteúdo: 1 de 2 anexos.",
    );
    expect(progressText(sum([searched(2), refused, { kind: "waiting" }]))).toBe(
      "Buscando no conteúdo: 2 de 3 anexos. 2 ocorrências até agora.",
    );
  });
});

describe("o que ficou de fora", () => {
  const files = [attachment(1, "a.pdf"), attachment(2, "b.pdf"), attachment(3, "c.pdf")];

  it("junta os não buscados pelo motivo, na ordem da lista", () => {
    const outcomes = new Map<number, Outcome>([
      [1, refused],
      [2, { kind: "refused", reason: "image" }],
      [3, refused],
    ]);
    const groups = refusalGroups(files, outcomes).map(({ reason, attachments }) => [
      reason,
      attachments.map(({ name }) => name),
    ]);
    expect(groups).toEqual([
      ["Com senha", ["a.pdf", "c.pdf"]],
      ["Imagem: o Violeta não lê o texto de imagens", ["b.pdf"]],
    ]);
  });

  it("diz o que faltou em cada um dos buscados em parte", () => {
    const outcomes = new Map<number, Outcome>([
      [1, searched(0, [{ kind: "unfinished", read: 40, total: 1200 }, { kind: "nested" }])],
      [2, searched(5)],
      [3, searched(1, [{ kind: "left_out", what: ["comment", "equation"] }])],
    ]);
    expect(partialNotes(files, outcomes).map(({ text }) => text)).toEqual([
      "o tempo acabou: buscado até a página 40 de 1.200; tem anexos dentro dele, que não foram buscados",
      "não foram lidos: comentários e equações",
    ]);
  });
});

describe("a linha do anexo", () => {
  it("traz a contagem, a página e o trecho", () => {
    expect(rowHit(searched(2, [], 7))).toEqual({
      text: "2 ocorrências",
      page: 7,
      excerpt: EXCERPT,
    });
  });

  it("não afirma que o termo só está no nome sem ter lido o conteúdo", () => {
    expect(rowHit(searched(0)).text).toBe("Só no nome ou nos dados do anexo");
    expect(rowHit(searched(0, [{ kind: "nested" }])).text).toBe(
      "Achado no nome ou nos dados do anexo",
    );
    expect(rowHit(refused).text).toBe("Achado no nome ou nos dados do anexo; conteúdo não buscado");
  });
});
