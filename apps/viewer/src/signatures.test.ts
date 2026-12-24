import { describe, expect, it } from "vitest";

import type { Signature, SignatureListing } from "./ipc";
import { noticeText, signerLabel } from "./signatures";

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

describe("o aviso de documento assinado", () => {
  it("nunca afirma que a assinatura vale", () => {
    const cases = [
      [signature()],
      [signature({ coverage: "changed_after" })],
      [signature({ kind: "timestamp" })],
    ];
    for (const signatures of cases)
      expect(noticeText(listing(...signatures))).toContain("A validade não foi conferida.");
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

describe("signerLabel", () => {
  it("diz quando o arquivo não informa quem assinou", () => {
    expect(signerLabel(signature({ signer: "Ana Lima" }))).toBe("Ana Lima");
    expect(signerLabel(signature())).toBe("Assinante não informado no arquivo");
    expect(signerLabel(signature({ kind: "timestamp" }))).toBe("Carimbo de tempo");
  });
});
