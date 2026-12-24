import { expect, test } from "./app";
import { buildPdf } from "./pdf";
import { area, goToPage } from "./view";

const SCANNED = /Documento digitalizado/;

test("um documento digitalizado se declara sem texto", async ({ app }) => {
  const scanned = buildPdf({ pages: Array.from({ length: 30 }, () => ({})) });
  await app.launch({ documents: [{ name: "digitalizado.pdf", bytes: scanned }] });
  await expect(area(app)).toHaveAttribute("aria-description", SCANNED);
});

test("um documento com capa em imagem não passa por digitalizado", async ({ app }) => {
  const pages = Array.from({ length: 30 }, (_, index) => ({ lines: index < 2 ? [] : ["texto"] }));
  await app.launch({ documents: [{ name: "misto.pdf", bytes: buildPdf({ pages }) }] });
  await goToPage(app, 3);
  await expect(app.workspace.getByText("texto").first()).toBeVisible();
  await app.page.waitForTimeout(300);
  await expect(area(app)).not.toHaveAttribute("aria-description", SCANNED);
});

test("achar texto fora da amostra desfaz o aviso de digitalizado", async ({ app }) => {
  const pages = Array.from({ length: 60 }, (_, index) => ({
    lines: index === 1 ? ["achado"] : [],
  }));
  await app.launch({ documents: [{ name: "quase.pdf", bytes: buildPdf({ pages }) }] });
  await expect(area(app)).toHaveAttribute("aria-description", SCANNED);
  await app.page.getByRole("searchbox", { name: "Buscar no documento" }).fill("achado");
  await expect(app.page.locator(".search-count")).toHaveText("1 de 1");
  await expect(area(app)).not.toHaveAttribute("aria-description", SCANNED);
});
