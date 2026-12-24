import type { Signature } from "../src/ipc";
import { expect, test } from "./app";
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

test("o documento assinado avisa, sem dizer que a assinatura vale, e lista as assinaturas", async ({
  app,
}) => {
  await app.launch({
    documents: [{ name: "parecer.pdf", bytes: textPdf("Parecer", 2), signatures: [ana, unnamed] }],
  });
  const notice = app.workspace.getByRole("region", { name: "Assinaturas do documento" });
  await expect(notice).toContainText(
    "Este documento tem 2 assinaturas digitais e foi alterado depois. A validade não foi conferida.",
  );
  // A faixa empurra a página para baixo em vez de cobri-la.
  const [band, viewer] = await Promise.all([
    notice.boundingBox(),
    app.workspace.getByLabel("Documento", { exact: true }).boundingBox(),
  ]);
  expect(viewer?.y).toBeGreaterThanOrEqual((band?.y ?? 0) + (band?.height ?? 0));

  await app.workspace.locator(".viewer-container").focus();
  await app.page.keyboard.press("Shift+F6");
  const open = notice.getByRole("button", { name: "Ver assinaturas" });
  await expect(open, "a faixa é uma das áreas do F6").toBeFocused();
  await app.page.keyboard.press("Enter");
  const dialog = app.page.getByRole("dialog", { name: "Assinaturas do documento" });
  await expect(dialog).toContainText("o certificado de quem assinou não foi verificado");
  const items = dialog.getByRole("listitem");
  await expect(items).toHaveCount(2);
  await expect(items.nth(0)).toContainText("Ana Lima");
  await expect(items.nth(0)).toContainText("02/03/2026, 10:15");
  await expect(items.nth(0)).toContainText("Aprovo o parecer");
  await expect(items.nth(0)).toContainText("Recife");
  await expect(items.nth(1)).toContainText("Assinante não informado no arquivo");
  await expect(items.nth(1)).toContainText("O documento foi alterado depois.");
  await expect(items.nth(1)).not.toContainText("Motivo");
  await app.page.keyboard.press("Escape");
  await expect(open).toBeFocused();

  // Ocultada a faixa, a lista continua no menu.
  await notice.getByRole("button", { name: "Ocultar aviso" }).click();
  await expect(notice).toBeHidden();
  await app.page.getByRole("button", { name: "Mais opções" }).click();
  await app.page.getByRole("menuitem", { name: "Assinaturas digitais" }).click();
  await expect(dialog).toBeVisible();
});

test("sem assinatura não há faixa nem item no menu", async ({ app }) => {
  await app.launch({ documents: [{ name: "oficio.pdf", bytes: textPdf("Ofício", 1) }] });
  await expect.poll(async () => (await app.calls("list_signatures")).length).toBe(1);
  await expect(app.workspace.locator(".notice")).toBeHidden();
  await app.page.getByRole("button", { name: "Mais opções" }).click();
  await expect(app.page.getByRole("menuitem", { name: "Assinaturas digitais" })).toHaveCount(0);
});

test("a faixa cabe na janela mais estreita, nos dois temas", async ({ app }) => {
  await app.page.setViewportSize({ width: 720, height: 480 });
  await app.launch({
    documents: [{ name: "parecer.pdf", bytes: textPdf("Parecer", 1), signatures: [ana] }],
  });
  const notice = app.workspace.locator(".notice");
  for (const theme of ["dark", "light"]) {
    await app.page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await expect(notice.getByRole("button", { name: "Ver assinaturas" })).toBeInViewport({
      ratio: 1,
    });
    await expect(notice.getByRole("button", { name: "Ocultar aviso" })).toBeInViewport({
      ratio: 1,
    });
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
  await app.workspace.getByRole("button", { name: "Ver assinaturas" }).click();
  await expect(app.page.getByRole("dialog")).toContainText(missing);
});

test("assinatura que não se consegue ler também é avisada", async ({ app }) => {
  await app.launch({
    documents: [{ name: "torto.pdf", bytes: textPdf("Torto", 1) }],
    failures: { list_signatures: "malformed_pdf" },
  });
  await expect(app.workspace.locator(".notice")).toContainText(
    "parece ter assinatura digital, mas não foi possível lê-la",
  );
  await expect(app.workspace.getByRole("button", { name: "Ver assinaturas" })).toBeHidden();
});
