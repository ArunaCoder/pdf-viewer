import type { Attachment, DocumentBlock, DocumentInline, DocumentPreview } from "../src/ipc";
import { expect, test, type ViewerApp } from "./app";
import { textPdf } from "./pdf";

const DRAFT: Attachment = {
  id: 1,
  name: "minuta.docx",
  description: null,
  mimeType: null,
  declaredSize: 20_480,
  created: null,
  modified: null,
  hasChecksum: false,
  relationship: null,
  origin: { kind: "document" },
  kind: "document",
  executable: false,
};

type Paragraph = Extract<DocumentBlock, { type: "paragraph" }>;

function clause(marker: string | null, text: string, more: DocumentInline[] = []): Paragraph {
  return {
    type: "paragraph",
    role: { kind: "list_item", level: 0 },
    marker:
      marker === null ? { kind: "unknown" } : { kind: "label", text: marker, gap: "tab" as const },
    align: "start",
    inlines: [{ type: "text", text, marks: [] }, ...more],
  };
}

function plain(text: string): Paragraph {
  return { ...clause(null, text), role: { kind: "body" }, marker: null };
}

const PREVIEW: DocumentPreview = {
  format: "docx",
  headers: [{ scope: "first", blocks: [plain("Município de Exemplo")] }],
  blocks: [
    clause("CLÁUSULA PRIMEIRA –", "Do objeto", [{ type: "note", index: 0 }]),
    clause("1.1.", "O prazo é de ", [
      { type: "text", text: "30", marks: ["deleted"] },
      { type: "text", text: "60", marks: ["inserted"] },
      { type: "text", text: " dias.", marks: [] },
    ]),
    clause(null, "Da garantia"),
    clause("1.3.", "Juros: ", [{ type: "omitted", kind: "equation" }]),
    { type: "text_box", blocks: [plain("Minuta sujeita a revisão")] },
    ...Array.from({ length: 60 }, (_, index) => clause(`2.${index + 1}.`, "Das obrigações.")),
  ],
  footers: [
    { scope: "all", blocks: [{ ...plain("Página "), inlines: [{ type: "page_number" }] }] },
  ],
  footnotes: [{ kind: "footnote", label: "1", blocks: [plain("Conforme o edital.")] }],
  images: [],
  notes: {
    hasMacros: false,
    trackedChanges: true,
    omitted: [
      { kind: "number", count: 1 },
      { kind: "equation", count: 1 },
    ],
    truncated: false,
  },
};

async function openPreview(app: ViewerApp) {
  await app.launch({
    documents: [
      {
        name: "processo.pdf",
        bytes: textPdf("Processo", 1),
        listing: { attachments: [DRAFT], unreadable: [] },
      },
    ],
    responses: { attachment_document_preview: PREVIEW },
  });
  await app.page
    .getByRole("toolbar")
    .getByRole("button", { name: /^Anexos/ })
    .click();
  await app.workspace.getByRole("button", { name: "Visualizar" }).click();
  const dialog = app.page.getByRole("dialog");
  await expect(dialog.getByRole("article")).toBeVisible();
  return dialog;
}

test("a prévia do .docx mostra o número de cada cláusula e diz qual não se sabe", async ({
  app,
}) => {
  const dialog = await openPreview(app);
  const items = dialog.locator(".doc-li");
  await expect(items.nth(0)).toHaveText("CLÁUSULA PRIMEIRA – Do objeto1");
  await expect(items.nth(1)).toHaveText("1.1. O prazo é de 3060 dias.");
  await expect(items.nth(2)).toHaveText("[nº ?] Da garantia");
  await expect(items.nth(3)).toHaveText("1.3. Juros: [equação não exibida]");
  await expect(dialog.getByRole("deletion")).toHaveCSS("text-decoration-line", "line-through");
  await expect(dialog.getByRole("insertion")).toHaveCSS("text-decoration-line", "underline");

  // Medidos juntos: a janela ainda pode estar abrindo, com a escala no meio do caminho.
  const inset = await items.nth(1).evaluate((item) => {
    const marker = item.querySelector(".doc-marker");
    return (marker?.getBoundingClientRect().left ?? 0) - item.getBoundingClientRect().left;
  });
  expect(inset, "o marcador não sai da folha pela margem").toBeGreaterThanOrEqual(0);
});

test("a prévia avisa o que falta antes do texto", async ({ app }) => {
  const dialog = await openPreview(app);
  await expect(dialog.locator(".doc-notices li")).toHaveText([
    /O número de um item não pôde ser calculado com certeza/,
    /alterações ainda não aceitas/,
    "Não aparecem na pré-visualização: 1 equação.",
  ]);
  await expect(dialog.locator(".doc-notices li").first()).toBeInViewport();
  await expect(dialog.getByRole("region", { name: "Cabeçalho da primeira página" })).toContainText(
    "Município de Exemplo",
  );
  await expect(dialog.getByRole("region", { name: "Rodapé" })).toContainText("[nº da página]");
  await expect(dialog.getByText("Minuta sujeita a revisão")).toBeVisible();
});

test("a chamada leva à nota de rodapé, e a nota volta ao texto", async ({ app }) => {
  const dialog = await openPreview(app);
  const call = dialog.getByRole("button", { name: "Nota de rodapé 1", exact: true });
  const note = dialog.getByRole("note");
  await expect(note).not.toBeInViewport();
  await call.click();
  await expect(note).toBeInViewport();
  await expect(note).toContainText("Conforme o edital.");
  await dialog.getByRole("button", { name: "Nota de rodapé 1: voltar ao texto" }).click();
  await expect(call).toBeInViewport();
  await expect(call).toBeFocused();
});
