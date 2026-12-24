import { describe, expect, it } from "vitest";

import type { Signature } from "./ipc";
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

describe("o aviso de documento assinado", () => {
  it("nunca afirma que a assinatura vale", () => {
    const cases = [
      [signature()],
      [signature({ coverage: "changed_after" })],
      [signature({ kind: "timestamp" })],
    ];
    for (const signatures of cases)
      expect(noticeText(signatures)).toContain("A validade não foi conferida.");
  });

  it("conta assinaturas e carimbos de tempo, e diz se houve alteração depois", () => {
    expect(noticeText([])).toBeNull();
    expect(noticeText([signature()])).toMatch(/^Este documento tem 1 assinatura digital\. /);
    expect(
      noticeText([
        signature({ coverage: "before_later_signature" }),
        signature({ coverage: "before_later_signature" }),
        signature({ kind: "timestamp" }),
      ]),
    ).toMatch(/^Este documento tem 2 assinaturas digitais e 1 carimbo de tempo\. /);
    expect(noticeText([signature({ coverage: "changed_after" })])).toContain(
      "1 assinatura digital e foi alterado depois.",
    );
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
