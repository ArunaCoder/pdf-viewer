import { expect, test } from "./app";
import { buildPdf, textPdf } from "./pdf";
import { area, pageAt } from "./view";

const NOTE = { rect: { x: 60, y: 640, width: 24, height: 24 }, text: "Conferir este valor" };

function commented() {
  return [
    {
      name: "minuta.pdf",
      bytes: buildPdf({ pages: [{ lines: ["Minuta"], notes: [NOTE] }] }),
    },
  ];
}

test("o comentário mostra o ícone, a data daqui e textos em português", async ({ app }) => {
  await app.launch({ documents: commented() });
  const icon = pageAt(app, 1).locator(".textAnnotation img");
  await expect(icon).toHaveAttribute("alt", "Nota");
  await expect
    .poll(() => icon.evaluate((image: HTMLImageElement) => image.naturalWidth), "o ícone carrega")
    .toBeGreaterThan(0);
  await icon.click();
  const popup = pageAt(app, 1).locator(".popup");
  await expect(popup).toBeVisible();
  await expect(popup).toContainText("Conferir este valor");
  await expect(popup.locator(".popupDate")).toHaveText("02/03/2026, 10:00");
});

test("a data sem fuso é a que o arquivo diz, e a mesma das propriedades", async ({ app }) => {
  const bytes = buildPdf({ pages: [{ notes: [{ ...NOTE, date: "D:20260302" }] }] });
  await app.launch({ documents: [{ name: "minuta.pdf", bytes }] });
  await pageAt(app, 1).locator(".textAnnotation img").click();
  await expect(pageAt(app, 1).locator(".popupDate")).toHaveText("02/03/2026, 00:00");
});

test("o comentário com um ícone fora do formato aparece como nota", async ({ app }) => {
  const names = ["Star", "Checkmark", "Circle", "CrossHairs", "RightArrow", "UpArrow"];
  const notes = names.map((icon, index) => ({
    rect: { x: 60 + index * 40, y: 640, width: 24, height: 24 },
    text: icon,
    icon,
  }));
  await app.launch({
    documents: [{ name: "minuta.pdf", bytes: buildPdf({ pages: [{ notes }] }) }],
  });
  const icons = pageAt(app, 1).locator(".textAnnotation img");
  await expect(icons).toHaveCount(names.length);
  for (const icon of await icons.all()) {
    await expect
      .poll(() => icon.evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBeGreaterThan(0);
  }
  await expect(icons.first()).toHaveAttribute("alt", "Nota");
  await expect(icons.nth(1)).toHaveAttribute("alt", "Marca de conferido");
});

test("o balão do comentário é legível nos dois temas e com o documento reduzido", async ({
  app,
}) => {
  await app.launch({ documents: commented() });
  for (let step = 0; step < 8; step += 1) await app.page.keyboard.press("Control+-");
  await pageAt(app, 1).locator(".textAnnotation img").click();
  const popup = pageAt(app, 1).locator(".popup");
  await expect(popup).toBeVisible();
  for (const theme of ["dark", "light"]) {
    await app.page.evaluate((name) => {
      document.documentElement.dataset.theme = name;
    }, theme);
    const style = await popup.locator(".popupContent").evaluate((element) => ({
      size: Number.parseFloat(getComputedStyle(element).fontSize),
      color: getComputedStyle(element).color,
    }));
    expect(style.size).toBeGreaterThanOrEqual(12);
    expect(style.color).toBe("rgb(28, 18, 48)");
  }
});

test("as páginas se anunciam em português", async ({ app }) => {
  await app.launch({ documents: [{ name: "curto.pdf", bytes: textPdf("Curto", 2) }] });
  // O Fluent cerca o número com marcas invisíveis de direção do texto.
  await expect(area(app).getByRole("region", { name: /^Página .?1.?$/ })).toBeVisible();
});
