import type { AttachmentListing } from "../src/ipc";
import { attachment, expect, listing, test } from "./app";
import { buildPdf, textPdf } from "./pdf";

const LISTING = listing({
  attachments: [
    attachment({ id: 1, name: "nota.xml" }),
    attachment({ id: 2, name: "planilha.xlsx", kind: "other", mimeType: null }),
  ],
});

const ONE_DOCUMENT = {
  documents: [{ name: "contrato.pdf", bytes: textPdf("Contrato", 3), listing: LISTING }],
};

test("a gaveta fechada não recebe foco nem empurra a janela", async ({ app }) => {
  await app.launch(ONE_DOCUMENT);
  const { page } = app;
  await expect(page.locator(".drawer")).toBeHidden();
  for (let step = 0; step < 40; step += 1) {
    await page.keyboard.press("Tab");
    const state = await page.evaluate(() => ({
      inside: document.activeElement?.closest(".drawer") !== null,
      scrolled: document.body.scrollLeft + document.documentElement.scrollLeft,
      left: document.querySelector(".topbar")?.getBoundingClientRect().left,
    }));
    expect(state, `depois do ${step + 1}º Tab`).toEqual({ inside: false, scrolled: 0, left: 0 });
  }
});

test("a barra lateral fechada sai do caminho do Tab", async ({ app }) => {
  await app.launch(ONE_DOCUMENT);
  const { page } = app;
  await expect(page.locator(".sidebar-root")).toBeVisible();
  await page.keyboard.press("F4");
  await expect(page.locator(".sidebar-root")).toBeHidden();
  // Com a gaveta aberta em janela estreita, a barra lateral também cede o lugar.
  await page.keyboard.press("F4");
  await page.setViewportSize({ width: 900, height: 700 });
  await page.keyboard.press("Control+Shift+A");
  await expect(page.locator(".drawer")).toBeVisible();
  await expect(page.locator(".sidebar-root")).toBeHidden();
});

for (const width of [1360, 1000, 720]) {
  test(`a contagem de anexos fica à vista no título, com ${width} px`, async ({ app }) => {
    const attachments = Array.from({ length: 128 }, (_, index) =>
      attachment({ id: index + 1, name: `nota-${index + 1}.xml` }),
    );
    await app.page.setViewportSize({ width, height: 800 });
    await app.launch({
      documents: [
        { name: "lote.pdf", bytes: textPdf("Lote", 1), listing: listing({ attachments }) },
      ],
    });
    await app.page.keyboard.press("Control+Shift+A");
    await expect(app.page.locator(".drawer-count")).toHaveText("128");
    // As duas medidas saem do mesmo quadro: a gaveta ainda pode estar deslizando.
    const gap = await app.page.locator(".drawer-header").evaluate((header) => {
      const count = header.querySelector(".drawer-count")?.getBoundingClientRect();
      const actions = header.querySelector(".drawer-actions")?.getBoundingClientRect();
      return count && actions ? actions.left - count.right : Number.NaN;
    });
    expect(gap, "a contagem termina antes dos botões").toBeGreaterThanOrEqual(0);
  });
}

test("na janela estreita, a barra lateral e a gaveta se revezam", async ({ app }) => {
  await app.launch(ONE_DOCUMENT);
  const { page } = app;
  const toggle = page.getByRole("button", { name: "Painel lateral" });
  const drawer = app.workspace.locator(".drawer");
  const tabs = app.workspace.getByRole("tab", { name: "Páginas" });
  await page.keyboard.press("Control+Shift+A");
  await expect(tabs, "na larga, os dois").toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");

  await tabs.focus();
  await page.setViewportSize({ width: 1000, height: 700 });
  await expect(drawer).toBeVisible();
  await expect(tabs).toBeHidden();
  await expect(toggle, "o botão diz o que se vê").toHaveAttribute("aria-expanded", "false");
  await expect(toggle).not.toHaveClass(/active/);
  await expect(app.workspace.locator(".viewer-container")).toBeFocused();

  await page.keyboard.press("F4");
  await expect(tabs).toBeVisible();
  await expect(drawer).toBeHidden();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Control+Shift+A");
  await expect(drawer).toBeVisible();
  await expect(tabs).toBeHidden();
  await toggle.click();
  await expect(tabs).toBeVisible();
  await toggle.click();
  await expect(tabs).toBeHidden();
  await expect(drawer, "fechar a barra lateral não traz a gaveta").toBeHidden();
});

test("fechar a gaveta devolve o foco ao documento", async ({ app }) => {
  await app.launch(ONE_DOCUMENT);
  await app.page.keyboard.press("Control+Shift+A");
  const close = app.page.getByRole("button", { name: "Fechar painel" });
  await close.focus();
  await app.page.keyboard.press("Enter");
  await expect(app.page.locator(".drawer")).toBeHidden();
  await expect(app.workspace.locator(".viewer-container")).toBeFocused();
});

test.describe("clipe na página", () => {
  const withClips = (fields: Partial<AttachmentListing> = {}) => ({
    documents: [
      {
        name: "processo.pdf",
        bytes: buildPdf({
          pages: [
            {
              lines: ["Capa"],
              clips: [{ rect: { x: 100, y: 600, width: 24, height: 24 }, name: "outro.xml" }],
            },
            { lines: ["Corpo"] },
          ],
        }),
        listing: listing({
          attachments: [
            attachment({ id: 1, name: "geral.xml" }),
            attachment({ id: 2, name: "outro.xml", origin: { kind: "page", number: 1 } }),
          ],
          ...fields,
        }),
      },
    ],
  });

  test("desenhar o clipe não abre a gaveta", async ({ app }) => {
    await app.launch(withClips());
    await expect(app.page.locator(".fileAttachmentAnnotation")).toBeVisible();
    await expect(app.page.locator(".attachments-button .badge")).toHaveText("2");
    await expect(app.page.locator(".drawer")).toBeHidden();
  });

  for (const gesture of ["clique", "Enter", "Space"]) {
    test(`${gesture} no clipe abre a gaveta com o anexo dele em destaque`, async ({ app }) => {
      await app.launch(withClips());
      const clip = app.page.getByRole("button", { name: "Ver o anexo outro.xml" });
      if (gesture === "clique") await clip.click();
      else await clip.press(gesture);
      await expect(app.page.locator(".drawer")).toBeVisible();
      await expect(app.page.locator(".attachment.revealed .attachment-name")).toHaveText(
        "outro.xml",
      );
      await expect(app.page.locator(".attachment-name", { hasText: "outro.xml" })).toBeFocused();
    });
  }

  test("num portfólio lido pela metade, o clipe ainda leva ao anexo dele", async ({ app }) => {
    await app.launch(withClips({ portfolio: true, initialId: 1, incomplete: true }));
    await app.page.getByRole("button", { name: "Ver o anexo outro.xml" }).click();
    await expect(app.page.locator(".drawer")).toContainText("A lista pode estar incompleta");
    await expect(app.page.locator(".attachment.revealed")).toHaveCount(1);
    await expect(app.page.getByRole("button", { name: "outro.xml", exact: true })).toBeFocused();
  });

  test("o clipe de um anexo que não se leu abre a gaveta com o motivo", async ({ app }) => {
    await app.launch(withClips({ attachments: [], incomplete: true }));
    await app.page.getByRole("button", { name: "Ver o anexo outro.xml" }).click();
    await expect(app.page.locator(".drawer")).toContainText("Não foi possível ler os anexos");
  });
});

test("o convite para ver os anexos sai quando a gaveta abre", async ({ app }) => {
  await app.launch(ONE_DOCUMENT);
  const notice = app.page.locator(".toast", { hasText: "contrato.pdf tem 2 anexos." });
  await notice.getByRole("button", { name: "Ver anexos" }).click();
  await expect(app.page.locator(".drawer")).toBeVisible();
  await expect(notice).toHaveCount(0);
});

test("o convite para ver os anexos sai quando a aba fecha", async ({ app }) => {
  await app.launch(ONE_DOCUMENT);
  const notice = app.page.locator(".toast", { hasText: "contrato.pdf tem 2 anexos." });
  await expect(notice).toBeVisible();
  await app.page.keyboard.press("Control+W");
  await expect(notice).toHaveCount(0, { timeout: 2000 });
});

test("o convite não fica sobre a página de quem começou a ler", async ({ app }) => {
  const notice = app.page.locator(".toast", { hasText: "contrato.pdf tem 2 anexos." });
  const page = app.workspace.locator(".viewer-container");
  await app.launch(ONE_DOCUMENT);
  await page.hover();
  await app.page.keyboard.press("F6");
  await expect(notice, "pelo teclado ele continua ao alcance").toBeVisible();
  await expect(notice.getByRole("button", { name: "Ver anexos" })).toBeFocused();
  await app.page.mouse.wheel(0, 200);
  await expect(notice).toHaveCount(0, { timeout: 2000 });
  await expect(page, "o foco volta à leitura").toBeFocused();
  await expect(app.page.getByRole("button", { name: /^Anexos/ })).toContainText("2");
});

test("o convite de um documento que está atrás o traz para a frente, com a gaveta", async ({
  app,
}) => {
  await app.launch({
    documents: [
      {
        name: "com-anexo.pdf",
        bytes: textPdf("Um", 2),
        listing: listing({ attachments: [attachment()] }),
      },
      { name: "outro.pdf", bytes: textPdf("Outro", 2) },
    ],
  });
  await expect(app.page.locator(".tab.active")).toContainText("outro.pdf");
  await app.page.getByRole("button", { name: "Ver anexos" }).click();
  await expect(app.page.locator(".tab.active")).toContainText("com-anexo.pdf");
  await expect(app.workspace.getByRole("button", { name: "nota.xml", exact: true })).toBeVisible();
});

test("Enter em cada botão do anexo faz o que o botão diz", async ({ app }) => {
  await app.launch(ONE_DOCUMENT);
  await app.page.keyboard.press("Control+Shift+A");
  const item = app.page.locator(".attachment", { hasText: "nota.xml" });

  await item.getByRole("button", { name: "Salvar como…" }).press("Enter");
  await expect(app.page.locator(".toast-success")).toContainText("Anexo salvo em");
  expect(await app.calls("save_attachment")).toHaveLength(1);
  await expect(app.page.getByRole("dialog")).toHaveCount(0);

  const more = item.getByRole("button", { name: "Mais opções: nota.xml" });
  await more.press("Enter");
  await app.page.getByRole("menuitem", { name: "Visualizar" }).press("Enter");
  await expect(app.page.getByRole("dialog", { name: "nota.xml" })).toBeVisible();
  await app.page.keyboard.press("Escape");
  await expect(more, "o foco volta a quem abriu o menu").toBeFocused();

  await item.locator(".attachment-name").press("Enter");
  await expect(app.page.getByRole("dialog", { name: "nota.xml" })).toBeVisible();
});

test("duplo clique num botão do anexo não repete a ação nem abre a prévia", async ({ app }) => {
  await app.launch({ ...ONE_DOCUMENT, delays: { save_attachment: 600 } });
  await app.page.keyboard.press("Control+Shift+A");
  const save = app.page
    .locator(".attachment", { hasText: "nota.xml" })
    .getByRole("button", { name: "Salvar como…" });
  await save.dblclick();
  await expect(save, "o botão mostra que a ação corre").toHaveClass(/busy/);
  await expect(app.page.locator(".toast-success")).toBeVisible();
  await expect(save).not.toHaveAttribute("aria-busy", "true");
  expect(await app.calls("save_attachment")).toHaveLength(1);
  await expect(app.page.getByRole("dialog")).toHaveCount(0);
});

test("o aviso dado sobre a prévia aparece à frente dela e aceita clique", async ({ app }) => {
  await app.launch(ONE_DOCUMENT);
  await app.page.keyboard.press("Control+Shift+A");
  await app.page.locator(".attachment-name", { hasText: "nota.xml" }).click();
  const dialog = app.page.getByRole("dialog", { name: "nota.xml" });
  await dialog.getByRole("button", { name: "Salvar como…" }).click();
  const toast = app.page.locator(".toast-success");
  await expect(toast).toBeVisible();
  await toast.getByRole("button", { name: "Fechar aviso" }).click();
  await expect(toast).toHaveCount(0);
  await expect(dialog, "fechar o aviso não fecha a prévia").toBeVisible();
});
