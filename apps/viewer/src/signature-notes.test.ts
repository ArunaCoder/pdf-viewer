import { describe, expect, it } from "vitest";

import type {
  Signature,
  SignatureCheck,
  SignatureListing,
  SignerCertificate,
  VerifiedListing,
  VerifiedSignature,
} from "./ipc";
import {
  changesNote,
  contentNote,
  declaredRows,
  type Level,
  noticeText,
  periodNote,
  signerLabel,
  signerName,
  trustNote,
  verdictNote,
  verifiedNotice,
} from "./signature-notes";

const signature = (extra: Partial<Signature> = {}): Signature => ({
  kind: "signature",
  signer: null,
  signedAt: null,
  reason: null,
  location: null,
  coverage: "whole_document",
  ...extra,
});

const listing = (...signatures: Signature[]): SignatureListing => ({
  signatures,
  incomplete: false,
});

const certificate = (extra: Partial<SignerCertificate> = {}): SignerCertificate => ({
  subject: "Ana Lima",
  issuer: "Emissor de Teste",
  notBefore: "2025-01-10T12:00:00Z",
  notAfter: "2028-01-10T12:00:00Z",
  period: "current",
  declaredDate: "in_period",
  trust: "trusted",
  authority: null,
  ...extra,
});

const check = (extra: Partial<SignatureCheck> = {}): SignatureCheck => ({
  verdict: "valid",
  level: "good",
  content: "intact",
  reason: null,
  changes: "none",
  certificate: certificate(),
  ...extra,
});

const verified = (
  extra: Partial<SignatureCheck> = {},
  declared: Partial<Signature> = {},
): VerifiedSignature => ({ ...signature(declared), check: check(extra) });

const verifiedListing = (...signatures: VerifiedSignature[]): VerifiedListing => ({
  signatures,
  incomplete: false,
});

/** Um exemplo de cada veredito, com o peso que o Rust lhe dá. */
const LEVELS: Record<SignatureCheck["verdict"], Level> = {
  valid: "good",
  later_additions: "caution",
  changed_after: "caution",
  unconfirmed_signer: "caution",
  out_of_date: "caution",
  refused_signer: "bad",
  altered: "bad",
  mismatched: "bad",
  unchecked: "unknown",
};
const VERDICTS = Object.entries(LEVELS) as Array<[SignatureCheck["verdict"], Level]>;

describe("a faixa, antes de conferir", () => {
  it("nunca afirma que a assinatura vale", () => {
    const cases = [
      [signature()],
      [signature({ coverage: "changed_after" })],
      [signature({ kind: "timestamp" })],
    ];
    for (const signatures of cases)
      expect(noticeText(listing(...signatures))).toContain("A validade ainda não foi conferida.");
  });

  it("conta assinaturas e carimbos de tempo, e diz se houve alteração depois", () => {
    expect(noticeText(listing())).toBeNull();
    expect(noticeText(listing(signature()))).toMatch(/^Este documento tem 1 assinatura digital\. /);
    expect(
      noticeText(
        listing(
          signature({ coverage: "before_later_signature" }),
          signature({ coverage: "before_later_signature" }),
          signature({ kind: "timestamp" }),
        ),
      ),
    ).toMatch(/^Este documento tem 2 assinaturas digitais e 1 carimbo de tempo\. /);
    expect(noticeText(listing(signature({ coverage: "changed_after" })))).toContain(
      "1 assinatura digital e foi alterado depois.",
    );
  });

  it("diz quando pode haver outra que não se leu", () => {
    expect(noticeText({ ...listing(signature()), incomplete: true })).toContain(
      "pode haver outras assinaturas que não foi possível ler",
    );
    expect(noticeText(listing(signature()))).not.toContain("outras assinaturas");
  });

  it("a leitura que falhou também é avisada", () => {
    expect(noticeText("unreadable")).toContain("não foi possível lê-la");
  });
});

describe("a faixa, depois de conferir", () => {
  it("com uma assinatura, é o veredito dela", () => {
    for (const [verdict, level] of VERDICTS) {
      const one = verified({ verdict, level });
      expect(verifiedNotice(verifiedListing(one))).toEqual(verdictNote(one));
    }
  });

  it("com várias, conta cada tipo e fica com o peso da pior", () => {
    const good = verified();
    const caution = verified({ verdict: "changed_after", level: "caution" });
    const unknown = verified({ verdict: "unchecked", level: "unknown" });
    const bad = verified({ verdict: "altered", level: "bad" });
    expect(verifiedNotice(verifiedListing(good, good))).toMatchObject({
      level: "good",
      text: "Este documento tem 2 assinaturas digitais: 2 conferem.",
    });
    expect(verifiedNotice(verifiedListing(caution, good)).level).toBe("caution");
    expect(verifiedNotice(verifiedListing(good, unknown, caution)).level).toBe("unknown");
    expect(verifiedNotice(verifiedListing(good, caution, bad, unknown, good))).toMatchObject({
      level: "bad",
      text: "Este documento tem 5 assinaturas digitais: 1 é inválida, 1 não pôde ser conferida, 1 confere com ressalva, 2 conferem.",
    });
  });

  it("continua dizendo que pode haver outra que não se leu, e nunca que tudo confere", () => {
    for (const signatures of [[verified()], [verified(), verified()], []]) {
      const { level, text } = verifiedNotice({ signatures, incomplete: true });
      expect(text).toContain("pode haver outras");
      expect(level).toBe(signatures.length > 0 ? "caution" : "unknown");
    }
    const both = verifiedNotice({ signatures: [verified(), verified()], incomplete: true });
    expect(both.text).toContain("2 conferem.");
    expect(both.text).not.toContain("ressalva");
  });
});

describe("o veredito em palavras", () => {
  it("só o que é bom se diz conferido, e só o que é ruim se diz inválido", () => {
    for (const [verdict, level] of VERDICTS) {
      const { text } = verdictNote(verified({ verdict, level }));
      expect(text.startsWith("Assinatura conferida"), verdict).toBe(level === "good");
      expect(text.startsWith("Assinatura inválida"), verdict).toBe(level === "bad");
    }
  });

  it("diz quem reconhece o certificado, e não atribui ao Windows o que é do app", () => {
    const texts = (extra: Partial<SignerCertificate>) => {
      const one = verified({ certificate: certificate(extra) });
      const trust = trustNote(one.check);
      expect(trust.level).toBe("good");
      return [verdictNote(one).text, trust.text];
    };
    const start = "Assinatura conferida: o documento não mudou desde que foi assinado, e";
    const qualified = "É a da assinatura qualificada, na Lei 14.063/2020.";
    expect(texts({})).toEqual([
      `${start} o Windows reconhece quem emitiu o certificado.`,
      "O Windows reconhece quem o emitiu.",
    ]);
    expect(texts({ authority: "icp_brasil" })).toEqual([
      `${start} o Windows reconhece quem emitiu o certificado.`,
      `O Windows reconhece quem o emitiu: é da cadeia da ICP-Brasil. ${qualified}`,
    ]);
    expect(texts({ trust: "recognized", authority: "icp_brasil" })).toEqual([
      `${start} o certificado é da cadeia da ICP-Brasil.`,
      `Reconhecido pelo Violeta: é da cadeia da ICP-Brasil. ${qualified}`,
    ]);
    expect(texts({ trust: "recognized", authority: "gov_br" })).toEqual([
      `${start} o certificado é da cadeia do gov.br.`,
      "Reconhecido pelo Violeta: é da cadeia do gov.br. O governo classifica essa assinatura como avançada; a qualificada, na Lei 14.063/2020, é a da ICP-Brasil.",
    ]);
  });

  it("a assinatura que não bate não acusa só o certificado, nem só o conteúdo", () => {
    const one = verified({ verdict: "mismatched", level: "bad", content: "mismatched" });
    expect(verdictNote(one).text).toBe(
      "Assinatura inválida: ou o conteúdo mudou depois de assinado, ou ela não foi feita com o certificado que a acompanha.",
    );
    expect(contentNote(one)).toMatchObject({
      level: "bad",
      text: "Nada garante que é o que foi assinado: a assinatura não bate com ele e com o certificado que a acompanha.",
    });
  });

  it("o que não se conferiu diz por quê", () => {
    const text = (reason: SignatureCheck["reason"], kind: Signature["kind"] = "signature") => {
      const extra = { verdict: "unchecked", level: "unknown", content: "unchecked" } as const;
      return contentNote(verified({ ...extra, reason, certificate: null }, { kind })).text;
    };
    expect(text("weak_algorithm")).toContain("antigos");
    expect(text("timed_out")).toContain("demorou demais");
    expect(text("other_format")).toContain("formato");
    expect(text("other_format", "timestamp")).toContain("carimbo de tempo atesta uma data");
    const reasons = [
      "other_format",
      "unsound_range",
      "malformed",
      "no_certificate",
      "weak_algorithm",
      "unsupported_algorithm",
      "timed_out",
      "unavailable",
    ] as const;
    expect(new Set(reasons.map((reason) => text(reason))).size).toBe(reasons.length);
  });

  it("o emissor desconhecido não vira falsificação", () => {
    const { level, text } = trustNote(
      check({ certificate: certificate({ trust: "unknown_issuer" }) }),
    );
    expect(level).toBe("caution");
    expect(text).toContain("não quer dizer que a assinatura é falsa");
    expect(text).toContain("validar.iti.gov.br");
    expect(trustNote(check({ certificate: null })).level).toBe("unknown");
  });

  it("o prazo se diz para hoje e para a data declarada", () => {
    const text = (extra: Partial<SignerCertificate>) => periodNote(certificate(extra)).text;
    expect(periodNote(certificate())).toMatchObject({
      level: "good",
      text: "Vale de 10/01/2025 a 10/01/2028.",
    });
    expect(text({ period: "expired" })).toBe(
      "Venceu em 10/01/2028. Na data declarada da assinatura, estava no prazo.",
    );
    expect(text({ period: "expired", declaredDate: null })).toBe("Venceu em 10/01/2028.");
    expect(text({ period: "not_yet_valid", declaredDate: "in_future" })).toBe(
      "Só começa a valer em 10/01/2025. A data declarada da assinatura ainda não chegou.",
    );
    expect(periodNote(certificate({ declaredDate: "out_of_period" }))).toMatchObject({
      level: "caution",
      text: "Vale de 10/01/2025 a 10/01/2028. Na data declarada da assinatura, estava fora do prazo.",
    });
  });

  it("o acréscimo que ninguém abrange não passa por inofensivo", () => {
    expect(changesNote(check()).level).toBe("good");
    for (const changes of ["covered_by_later", "covered_by_unchecked", "uncovered"] as const)
      expect(changesNote(check({ changes })).level).toBe("caution");
    expect(changesNote(check({ changes: "uncovered" })).text).toContain("muda o que se vê");
  });
});

describe("o nome de quem assinou", () => {
  it("sem conferir, é o que o arquivo declara, e diz isso", () => {
    expect(signerLabel(signature({ signer: "Ana Lima" }))).toBe("Ana Lima");
    expect(signerLabel(signature())).toBe("Assinante não informado no arquivo");
    expect(signerLabel(signature({ kind: "timestamp" }))).toBe("Carimbo de tempo");
    expect(signerName(signature({ signer: "Ana Lima" }))).toEqual({
      name: "Ana Lima",
      source: "Nome declarado pelo arquivo, sem confirmação",
    });
    expect(signerName(signature()).source).toBeNull();
  });

  it("conferido, é o do certificado, e o declarado que difere aparece à parte", () => {
    const other = { signer: "Outra Pessoa" };
    expect(signerName(verified({}, other))).toEqual({
      name: "Ana Lima",
      source: "Nome conferido no certificado",
    });
    const names = (declared: Partial<Signature>) =>
      declaredRows(verified({}, declared)).filter(([label]) => label === "Nome declarado");
    expect(names(other)).toEqual([["Nome declarado", "Outra Pessoa"]]);
    expect(names({ signer: "Ana Lima" })).toEqual([]);
  });

  it("a data é sempre a declarada, e a que falta não se inventa", () => {
    const row = (declared: Partial<Signature>) => declaredRows(verified({}, declared));
    expect(row({ signedAt: "2026-03-02T10:15:00-03:00" })).toEqual([
      ["Data declarada", expect.stringContaining("02/03/2026")],
    ]);
    expect(row({ signedAt: null })).toEqual([["Data declarada", "Não encontrada"]]);
    expect(row({ signedAt: null, kind: "timestamp" })).toEqual([]);
    expect(periodNote(certificate({ declaredDate: null })).text).not.toContain("data declarada");
  });

  it("só se diz conferido quando o Windows ou o app reconhecem o emissor", () => {
    for (const trust of ["trusted", "recognized"] as const)
      expect(signerName(verified({ certificate: certificate({ trust }) })).source, trust).toBe(
        "Nome conferido no certificado",
      );
    const trusts = [
      "unknown_issuer",
      "self_signed",
      "not_for_signing",
      "weak_algorithm",
      "blocked",
      "rejected",
      "unchecked",
    ] as const;
    for (const trust of trusts) {
      const { name, source } = signerName(verified({ certificate: certificate({ trust }) }));
      expect(name).toBe("Ana Lima");
      expect(source, trust).toBe("Nome que está no certificado, sem confirmação");
    }
    const unproven = verified({ certificate: null }, { signer: "Outra Pessoa" });
    expect(signerName(unproven).source).toBe("Nome declarado pelo arquivo, sem confirmação");
  });
});
