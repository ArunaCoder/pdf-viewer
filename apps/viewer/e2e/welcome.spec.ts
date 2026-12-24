import { expect, test } from "./app";
import { textPdf } from "./pdf";

test("sem documento, a tela inicial ocupa a janela e mostra abrir e recentes", async ({ app }) => {
  await app.launch({ recent: [{ name: "contrato.pdf", folder: "C:\\Documentos" }] });
  const viewport = app.page.viewportSize();
  const stage = await app.page.locator(".stage").boundingBox();
  expect(stage?.height, "a área principal vai da barra de abas ao fim da janela").toBeGreaterThan(
    (viewport?.height ?? 0) * 0.8,
  );
  await expect(app.page.getByRole("button", { name: "Abrir PDF", exact: true })).toBeInViewport();
  await expect(app.page.getByRole("button", { name: /contrato\.pdf/ })).toBeInViewport();
});

test("com documento, a barra aparece e a primeira página é desenhada", async ({ app }) => {
  await app.launch({ documents: [{ name: "relatorio.pdf", bytes: textPdf("Relatório", 3) }] });
  await expect(app.page.getByRole("toolbar", { name: "Documento" })).toBeVisible();
  await expect(app.workspace.getByText("Relatório, página 1")).toBeVisible();
  await expect(app.page.locator(".page-total")).toHaveText("de 3");
});
