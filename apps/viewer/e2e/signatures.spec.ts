import type { Signature, SignatureCheck } from "../src/ipc";
import { expect, goodCheck, test } from "./app";
import { textPdf } from "./pdf";

const ana: Signature = {
  kind: "signature",
  signer: "Ana Lima",
  signedAt: "2026-03-02T10:15:00-03:00",
  reason: "Aprovo o parecer",
  location: "Recife",
  coverage: "before_later_signature",
};
const unnamed: Signature = {
  kind: "signature",
  signer: null,
  signedAt: null,
  reason: null,
  location: null,
  coverage: "changed_after",
};

const NOTICE = { name: "Assinaturas do documento" };

test("o documento assinado avisa, e a conferência pedida diz o que se apurou de cada assinatura", async ({
  app,
}) => {
  const { certificate } = goodCheck();
  if (!certificate) throw new Error("o certificado");
  await app.launch({
    documents: [
      {
        name: "parecer.pdf",
        bytes: textPdf("Parecer", 2),
        signatures: [{ ...ana, signer: "Nome Declarado" }, unnamed],
        checks: [
          goodCheck({
            verdict: "later_additions",
            level: "caution",
            changes: "covered_by_later",
          }),
          goodCheck({
            verdict: "changed_after",
            level: "caution",
            changes: "uncovered",
            certificate: { ...certificate, subject: "Bruno Reis", trust: "unknown_issuer" },
          }),
        ],
      },
    ],
    delays: { verify_signatures: 400 },
  });
  const notice = app.workspace.getByRole("region", NOTICE);
  await expect(notice).toContainText(
    "Este documento tem 2 assinaturas digitais e foi alterado depois. A validade ainda não foi conferida.",
  );
  expect(await app.calls("verify_signatures"), "só se confere a pedido").toEqual([]);
  // A faixa empurra a página para baixo em vez de cobri-la.
  const [band, viewer] = await Promise.all([
    notice.boundingBox(),
    app.workspace.getByLabel("Documento", { exact: true }).boundingBox(),
  ]);
  expect(viewer?.y).toBeGreaterThanOrEqual((band?.y ?? 0) + (band?.height ?? 0));

  await app.workspace.locator(".viewer-container").focus();
  await app.page.keyboard.press("Shift+F6");
  const check = notice.getByRole("button", { name: "Conferir assinaturas" });
  await expect(check, "a faixa é uma das áreas do F6").toBeFocused();
  await app.page.keyboard.press("Enter");

  // Enquanto confere, aparece o que o arquivo declara, dito assim.
  const dialog = app.page.getByRole("dialog", NOTICE);
  const status = dialog.locator(".signature-status[role=status]");
  await expect(status).toHaveText("Conferindo as assinaturas…");
  const items = dialog.getByRole("listitem");
  await expect(items).toHaveCount(2);
  await expect(items.nth(0)).toContainText("Nome Declarado");
  await expect(items.nth(0)).toContainText("Nome declarado pelo arquivo, sem confirmação");
  await expect(items.nth(1)).toContainText("Assinante não informado no arquivo");

  const summary = "2 assinaturas digitais: 2 conferem com ressalva.";
  await expect(status, "quem ouve recebe o resumo").toContainText(summary);
  await expect(dialog).toContainText("não verificou se algum certificado foi cancelado");
  await expect(items.nth(0).locator("strong")).toHaveText("Ana Lima");
  await expect(items.nth(0)).toContainText("Nome conferido no certificado");
  await expect(items.nth(0)).toContainText("mas o documento recebeu acréscimos depois dela");
  await expect(items.nth(0)).toContainText("Emitido por Emissor de Teste.");
  await expect(items.nth(0)).toContainText("Vale de 10/01/2025 a 10/01/2028.");
  await expect(items.nth(0)).toContainText("02/03/2026, 10:15");
  await expect(items.nth(0)).toContainText("Aprovo o parecer");
  await expect(items.nth(0)).toContainText("Recife");
  const declared = items.nth(0).locator("dt", { hasText: "Nome declarado" });
  await expect(declared.locator("+ dd")).toHaveText("Nome Declarado");
  await expect(items.nth(1).locator("strong")).toHaveText("Bruno Reis");
  await expect(items.nth(1)).toContainText("Nome que está no certificado, sem confirmação");
  await expect(items.nth(1)).toContainText("o documento foi alterado depois desta assinatura");
  await expect(items.nth(1)).toContainText("não quer dizer que a assinatura é falsa");
  await expect(items.nth(1)).not.toContainText("Motivo");
  const date = items.nth(1).locator("dt", { hasText: "Data declarada" });
  await expect(date.locator("+ dd"), "a data que falta não se inventa").toHaveText(
    "Não encontrada",
  );

  await app.page.keyboard.press("Escape");
  await expect(notice).toContainText(summary);
  const open = notice.getByRole("button", { name: "Ver assinaturas" });
  await expect(open).toBeFocused();

  // Ocultada a faixa, a lista continua no menu, e não se confere de novo o mesmo arquivo.
  await notice.getByRole("button", { name: "Ocultar aviso" }).press("Enter");
  await expect(notice).toBeHidden();
  await expect(app.workspace.locator(".viewer-container"), "o foco não se perde").toBeFocused();
  await app.page.getByRole("button", { name: "Mais opções" }).click();
  await app.page.getByRole("menuitem", { name: "Assinaturas digitais" }).click();
  await expect(items.nth(1)).toContainText("Bruno Reis");
  expect(await app.calls("verify_signatures")).toHaveLength(1);
});

test("o emissor que só o app reconhece aparece com a cadeia dele, e sem o nome do Windows", async ({
  app,
}) => {
  const { certificate } = goodCheck();
  if (!certificate) throw new Error("o certificado");
  await app.launch({
    documents: (["gov_br", "icp_brasil"] as const).map((authority) => ({
      name: `${authority}.pdf`,
      bytes: textPdf("Parecer", 1),
      signatures: [{ ...ana, coverage: "whole_document" as const }],
      checks: [goodCheck({ certificate: { ...certificate, trust: "recognized", authority } })],
    })),
  });
  for (const [name, chain, kind] of [
    ["icp_brasil.pdf", "da cadeia da ICP-Brasil", "É a da assinatura qualificada"],
    ["gov_br.pdf", "da cadeia do gov.br", "classifica essa assinatura como avançada"],
  ] as const) {
    await app.page.getByRole("tab", { name }).click();
    const notice = app.workspace.getByRole("region", NOTICE);
    await notice.getByRole("button", { name: "Conferir assinaturas" }).click();
    const item = app.page.getByRole("dialog", NOTICE).getByRole("listitem");
    await expect(item).toContainText(`e o certificado é ${chain}.`);
    await expect(item).toContainText(`Reconhecido pelo Violeta: é ${chain}.`);
    await expect(item).toContainText(kind);
    await expect(item).toContainText("Nome conferido no certificado");
    await expect(item).not.toContainText("Windows");
    await app.page.keyboard.press("Escape");
    await expect(notice).toContainText("Assinatura conferida: o documento não mudou");
    await expect(notice).toContainText(chain);
  }
});

test("o que não se conferiu diz por quê, e a falha deixa tentar de novo", async ({ app }) => {
  await app.launch({
    documents: [{ name: "parecer.pdf", bytes: textPdf("Parecer", 1), signatures: [ana] }],
    failures: { verify_signatures: "malformed_pdf" },
  });
  const notice = app.workspace.getByRole("region", NOTICE);
  await notice.getByRole("button", { name: "Conferir assinaturas" }).click();
  const dialog = app.page.getByRole("dialog", NOTICE);
  await expect(dialog.getByRole("alert")).toContainText("As assinaturas não foram conferidas.");
  await expect(dialog.getByRole("listitem"), "o que se leu continua na tela").toContainText(
    "Ana Lima",
  );
  await expect(notice).toContainText("A validade ainda não foi conferida.");

  await app.page.evaluate(() => window.recoverRust("verify_signatures"));
  await dialog.getByRole("button", { name: "Tentar de novo" }).click();
  await expect(dialog.getByRole("alert")).toBeEmpty();
  await expect(dialog.getByRole("listitem")).toContainText(
    "O Windows não conseguiu fazer a conferência.",
  );
  await expect(notice).toContainText("Não foi possível conferir esta assinatura.");
  await app.page.keyboard.press("Escape");
  await expect(dialog, "o foco ficou no diálogo").toHaveCount(0);
});

test("sem assinatura não há faixa nem item no menu", async ({ app }) => {
  await app.launch({ documents: [{ name: "oficio.pdf", bytes: textPdf("Ofício", 1) }] });
  await expect.poll(async () => (await app.calls("list_signatures")).length).toBe(1);
  await expect(app.workspace.locator(".notice")).toBeHidden();
  await app.page.getByRole("button", { name: "Mais opções" }).click();
  await expect(app.page.getByRole("menuitem", { name: "Assinaturas digitais" })).toHaveCount(0);
});

test("a faixa e a conferência cabem na janela mais estreita, nos dois temas", async ({ app }) => {
  await app.page.setViewportSize({ width: 720, height: 480 });
  const levels = ["good", "caution", "bad", "unknown"] as const;
  const checks: SignatureCheck[] = [
    goodCheck(),
    goodCheck({ verdict: "changed_after", level: "caution", changes: "uncovered" }),
    goodCheck({ verdict: "altered", level: "bad", content: "altered" }),
    goodCheck({
      verdict: "unchecked",
      level: "unknown",
      content: "unchecked",
      reason: "malformed",
      certificate: null,
    }),
  ];
  await app.launch({
    documents: [
      {
        name: "parecer.pdf",
        bytes: textPdf("Parecer", 1),
        signatures: checks.map(() => ({ ...ana, signer: "Nome".repeat(40) })),
        checks,
        lostSignatures: true,
      },
    ],
  });
  const notice = app.workspace.getByRole("region", NOTICE);
  const dialog = app.page.getByRole("dialog", NOTICE);
  for (const [theme, label] of [
    ["dark", "Conferir assinaturas"],
    ["light", "Ver assinaturas"],
  ] as const) {
    await app.page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    const open = notice.getByRole("button", { name: label });
    await expect(open).toBeInViewport({ ratio: 1 });
    await expect(notice.getByRole("button", { name: "Ocultar aviso" })).toBeInViewport({
      ratio: 1,
    });
    await open.click();
    const verdicts = dialog.locator(".signature-verdict");
    await expect(verdicts).toHaveCount(levels.length);
    const colors = new Set<string>();
    for (const [at, level] of levels.entries()) {
      const verdict = verdicts.nth(at);
      await expect(verdict).toHaveAttribute("data-level", level);
      await expect(verdict.locator("svg")).toBeVisible();
      await expect(verdict).toHaveText(/\S/);
      colors.add(await verdict.locator("svg").evaluate((node) => getComputedStyle(node).color));
    }
    expect(colors.size, "cada peso tem a sua cor").toBe(levels.length);
    const overflow = await dialog.evaluate((node) =>
      [node, ...node.querySelectorAll(":not(.visually-hidden)")]
        .filter((one) => one.scrollWidth > one.clientWidth + 1 && one.clientWidth > 0)
        .map((one) => one.className),
    );
    expect(overflow, "nada sai de lado").toEqual([]);
    await app.page.keyboard.press("Escape");
  }
});

test("a lista a que pode faltar uma assinatura diz isso", async ({ app }) => {
  await app.launch({
    documents: [
      {
        name: "torto.pdf",
        bytes: textPdf("Torto", 1),
        signatures: [{ ...ana, coverage: "whole_document" }],
        lostSignatures: true,
      },
    ],
  });
  const missing = "pode haver outras assinaturas que não foi possível ler";
  await expect(app.workspace.locator(".notice")).toContainText(missing);
  await app.workspace.getByRole("button", { name: "Conferir assinaturas" }).click();
  await expect(app.page.getByRole("dialog")).toContainText(missing);
  await expect(app.workspace.locator(".notice")).toContainText("esta assinatura. Parte");
  await expect(app.workspace.locator(".notice")).toContainText(missing);
});

test("assinatura que não se consegue ler também é avisada", async ({ app }) => {
  await app.launch({
    documents: [{ name: "torto.pdf", bytes: textPdf("Torto", 1) }],
    failures: { list_signatures: "malformed_pdf" },
  });
  await expect(app.workspace.locator(".notice")).toContainText(
    "parece ter assinatura digital, mas não foi possível lê-la",
  );
  await expect(app.workspace.getByRole("button", { name: "Conferir assinaturas" })).toBeHidden();
});
