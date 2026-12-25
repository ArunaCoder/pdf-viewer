import { attachment, expect, listing, test, type ViewerApp } from "./app";
import { buildPdf, textPdf } from "./pdf";

const documents = [
  { name: "contrato.pdf", bytes: textPdf("Contrato", 3) },
  { name: "parecer.pdf", bytes: textPdf("Parecer", 3) },
];

const LOCKED = {
  documents: [{ name: "sigiloso.pdf", bytes: textPdf("Sigiloso", 2, { password: "segredo" }) }],
  waitForPage: false,
};

test("com um diálogo aberto, os atalhos do app não agem por trás", async ({ app }) => {
  await app.launch({ documents });
  const { page } = app;
  await page.keyboard.press("Control+D");
  const dialog = page.getByRole("dialog", { name: "Propriedades" });
  await expect(dialog).toBeVisible();
  for (const key of ["Control+D", "Control+W", "Control+Tab", "End", "n", "Control+Shift+A"]) {
    await page.keyboard.press(key);
  }
  await expect(page.getByRole("dialog"), "um diálogo só, e não um por atalho").toHaveCount(1);
  await expect(page.locator(".tab")).toHaveCount(2);
  await expect(app.tab("parecer.pdf")).toHaveClass(/active/);
  await expect(page.locator(".page-input")).toHaveValue("1");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(app.workspace.locator(".viewer-container")).toBeFocused();
});

test("o diálogo prende o foco e o devolve a quem o abriu", async ({ app }) => {
  await app.launch({ documents });
  const { page } = app;
  const more = page.getByRole("button", { name: "Mais opções" });
  await more.press("Enter");
  await page.keyboard.press("p");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Propriedades" })).toBeVisible();
  for (let step = 0; step < 6; step += 1) {
    await page.keyboard.press("Tab");
    const outside = await page.evaluate(() => {
      const { activeElement } = document;
      return activeElement !== document.body && activeElement?.closest("dialog") === null;
    });
    expect(outside, `depois do ${step + 1}º Tab`).toBe(false);
  }
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();
});

test("soltar fora da caixa uma seleção começada dentro não fecha o diálogo", async ({ app }) => {
  await app.launch({ documents });
  const { page } = app;
  await page.keyboard.press("Control+D");
  const dialog = page.getByRole("dialog", { name: "Propriedades" });
  const title = await dialog.locator("dd").first().boundingBox();
  await page.mouse.move((title?.x ?? 0) + 10, (title?.y ?? 0) + 5);
  await page.mouse.down();
  await page.mouse.move(20, 400);
  await page.mouse.up();
  await expect(dialog).toBeVisible();
  await page.mouse.click(20, 400);
  await expect(dialog, "o clique inteiro no fundo fecha").toHaveCount(0);
});

test("um PDF com a primeira página perdida diz que não abriu, também nas propriedades", async ({
  app,
}) => {
  await app.launch({
    documents: [
      {
        name: "quebrado.pdf",
        bytes: buildPdf({ pages: [{ missing: true }, { lines: ["Dois"] }] }),
      },
    ],
    waitForPage: false,
  });
  const { page } = app;
  await expect(app.workspace.getByRole("alert")).toContainText("Não foi possível abrir");
  await expect(page.getByRole("button", { name: "Aumentar zoom" })).toBeDisabled();
  await page.keyboard.press("Control+D");
  const dialog = page.getByRole("dialog", { name: "Propriedades" });
  await expect(dialog).toContainText("Não foi possível ler as propriedades");
  await expect(dialog, "o que se sabe do arquivo continua valendo").toContainText(
    "C:\\Documentos\\quebrado.pdf",
  );
});

test("o aviso de que o arquivo não abriu fica no meio da janela", async ({ app }) => {
  await app.launch({
    documents: [{ name: "lixo.pdf", bytes: Buffer.from("isto não é um PDF") }],
    waitForPage: false,
  });
  // O painel, que não tem o que mostrar, não guarda lugar.
  const card = app.workspace.locator(".load-error");
  await expect(card).toBeVisible();
  const off = await card.evaluate((node) => {
    const box = node.getBoundingClientRect();
    return Math.abs(box.left + box.width / 2 - window.innerWidth / 2);
  });
  expect(off).toBeLessThan(10);
});

test("um arquivo que não é PDF não deixa a gaveta esperando para sempre", async ({ app }) => {
  await app.launch({
    documents: [{ name: "lixo.pdf", bytes: Buffer.from("isto não é um PDF") }],
    waitForPage: false,
  });
  await expect(app.workspace.getByRole("alert")).toContainText("não é um PDF válido");
  await app.page.keyboard.press("Control+Shift+A");
  await expect(app.page.locator(".drawer")).toContainText("Não foi possível ler os anexos");
});

/** Os controles do diálogo de cima que o aviso cobre, mesmo em parte. */
function coveredByToast(app: ViewerApp): Promise<string[]> {
  return app.page.evaluate(() => {
    const toasts = [...document.querySelectorAll(".toast")].map((toast) =>
      toast.getBoundingClientRect(),
    );
    if (toasts.length === 0) return ["não há aviso"];
    const controls = document.querySelectorAll<HTMLElement>("dialog :is(button, input, select)");
    return [...controls]
      .filter((control) => !control.closest(".toast"))
      .filter((control) => {
        // O que a rolagem do corpo do diálogo esconde não está à vista para ser coberto.
        const box = control.getBoundingClientRect();
        const at = [box.left + box.width / 2, box.top + box.height / 2] as const;
        const scroller = control.closest(".modal-body")?.getBoundingClientRect();
        if (scroller && (at[1] < scroller.top || at[1] > scroller.bottom)) return false;
        return toasts.some(
          (toast) =>
            box.right > toast.left &&
            box.left < toast.right &&
            box.bottom > toast.top &&
            box.top < Math.min(toast.bottom, scroller?.bottom ?? toast.bottom),
        );
      })
      .map((control) => control.getAttribute("aria-label") ?? control.textContent ?? control.id);
  });
}

test("o aviso curto cobre só o que precisa da página, encostado no canto", async ({ app }) => {
  await app.launch({ documents: [{ name: "contrato.pdf", bytes: textPdf("Contrato", 3) }] });
  const { page } = app;
  await page.setViewportSize({ width: 1000, height: 700 });
  await page.keyboard.press("Control+b");
  const toast = page.locator(".toast", { hasText: "Página 1 marcada." });
  await expect(toast).toBeVisible();
  const box = await toast.boundingBox();
  expect(box?.width, "bem menos do que a largura máxima, de 420").toBeLessThan(360);
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeCloseTo(1000 - 16, 0);
});

test("na janela pequena, o aviso não cobre os botões do diálogo", async ({ app }) => {
  const listed = listing({ attachments: [attachment()] });
  await app.launch({
    documents: [{ name: "contrato.pdf", bytes: textPdf("Contrato", 3), listing: listed }],
  });
  const { page } = app;
  const toast = page.locator(".toast", { hasText: "contrato.pdf tem 1 anexo" });
  await page.setViewportSize({ width: 720, height: 480 });
  await expect(toast).toBeVisible();
  await toast.hover();
  await page.keyboard.press("Control+p");
  const dialog = page.getByRole("dialog", { name: "Imprimir" });
  await expect(dialog).toBeVisible();
  await expect(toast, "o aviso continua à vista, e alcançável").toBeInViewport({ ratio: 1 });
  expect(await coveredByToast(app)).toEqual([]);
  await expect(dialog.getByRole("button", { name: "Imprimir" })).toBeInViewport({ ratio: 1 });
  await dialog.getByRole("button", { name: "Cancelar" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(toast, "fechado o diálogo, o aviso volta ao canto").toBeVisible();

  // Aberto na janela grande, o diálogo não toca no aviso até ela encolher.
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.keyboard.press("Control+p");
  await expect(dialog).toBeVisible();
  expect(await coveredByToast(app)).toEqual([]);
  await expect(dialog.locator(".toast-stack.docked"), "com lugar, fica no canto").toHaveCount(0);
  await page.setViewportSize({ width: 720, height: 480 });
  await expect.poll(() => coveredByToast(app)).toEqual([]);
});

test.describe("senha", () => {
  test("clicar fora não descarta o documento", async ({ app }) => {
    await app.launch(LOCKED);
    const dialog = app.page.getByRole("dialog", { name: "PDF protegido" });
    await dialog.getByLabel("Senha do documento").fill("seg");
    await app.page.mouse.click(20, 400);
    await expect(dialog.getByLabel("Senha do documento")).toHaveValue("seg");
    await expect(app.page.locator(".tab")).toHaveCount(1);
  });

  test("a senha errada é dita no campo, e a certa abre", async ({ app }) => {
    await app.launch(LOCKED);
    const field = app.page.getByLabel("Senha do documento");
    await expect(field).toBeFocused();
    await field.fill("errada");
    await field.press("Enter");
    await expect(field).toHaveAttribute("aria-invalid", "true");
    await expect(field).toHaveAccessibleDescription("Senha incorreta. Tente de novo.");
    await expect(field).toBeFocused();
    await field.fill("segredo");
    await expect(field).toHaveAttribute("aria-invalid", "false");
    await field.press("Enter");
    await app.waitForPage();
    await expect(app.workspace.locator(".viewer-container")).toBeFocused();
  });

  test("sem digitar nada, o campo pede a senha", async ({ app }) => {
    await app.launch(LOCKED);
    await app.page.getByRole("button", { name: "Desbloquear" }).click();
    await expect(app.page.getByLabel("Senha do documento")).toHaveAccessibleDescription(
      "Digite a senha do documento.",
    );
  });

  test("o botão mostra e esconde a senha", async ({ app }) => {
    await app.launch(LOCKED);
    const field = app.page.getByLabel("Senha do documento");
    await field.fill("segredo");
    const reveal = app.page.getByRole("button", { name: "Mostrar senha" });
    await reveal.click();
    await expect(field).toHaveAttribute("type", "text");
    await expect(reveal).toHaveAttribute("aria-pressed", "true");
    await expect(field).toBeFocused();
    await reveal.click();
    await expect(field).toHaveAttribute("type", "password");
  });

  test("cancelar fecha a aba e diz por quê", async ({ app }) => {
    await app.launch(LOCKED);
    await app.page.getByRole("button", { name: "Cancelar e fechar" }).click();
    await expect(app.page.locator(".tab")).toHaveCount(0);
    await expect(app.page.locator(".toast")).toContainText(
      "sigiloso.pdf foi fechado: a senha não foi informada.",
    );
  });

  test("com vários protegidos, só o que está à vista pede a senha", async ({ app }) => {
    const locked = (name: string) => ({
      name,
      bytes: textPdf(name, 1, { password: "segredo", encrypted: true }),
    });
    await app.launch({
      documents: [
        locked("um.pdf"),
        locked("dois.pdf"),
        { name: "aberto.pdf", bytes: textPdf("Aberto", 1) },
        { ...locked("tres.pdf"), later: true },
      ],
    });
    const dialog = app.page.getByRole("dialog");
    // No diálogo à vista: o que acabou de fechar ainda leva um instante para sair da página.
    const password = dialog.getByLabel("Senha do documento");
    await app.page.waitForTimeout(500);
    await expect(dialog, "o documento aberto se lê sem interrupção").toHaveCount(0);

    await app.tab("um.pdf").click();
    await expect(dialog).toHaveCount(1);
    await expect(dialog).toContainText("um.pdf");
    // Um protegido que chega toma a frente, e com ela o pedido.
    await app.deliver("tres.pdf");
    await expect(dialog).toContainText("tres.pdf");
    await expect(dialog).toHaveCount(1);
    await password.fill("segredo");
    await app.page.keyboard.press("Enter");
    await app.waitForPage();
    await expect(dialog).toHaveCount(0);

    await app.tab("um.pdf").click();
    await expect(dialog).toContainText("um.pdf");
    await password.fill("errada");
    await app.page.keyboard.press("Enter");
    await expect(dialog).toContainText("Senha incorreta");
    // Desistir de um fecha a aba dele, e a vizinha, também protegida, pede a sua.
    await app.page.keyboard.press("Escape");
    await expect(dialog).toContainText("dois.pdf");
    await expect(dialog).toHaveCount(1);
    await expect(app.page.locator(".tab")).toHaveCount(3);
    await expect(app.page.locator(".toast")).toHaveText(
      "um.pdf foi fechado: a senha não foi informada.",
    );
  });
});
