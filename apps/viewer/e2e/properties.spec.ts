// Propriedades: o que o arquivo diz de si, dito como declaração, e a segurança dele.

import type { Locator } from "@playwright/test";

import type { Signature } from "../src/ipc";
import { expect, goodCheck, test, type ViewerApp } from "./app";
import { type PdfSpec, textPdf } from "./pdf";

async function openProperties(app: ViewerApp, spec: Partial<PdfSpec>): Promise<Locator> {
  await app.launch({
    documents: [{ name: "contrato.pdf", bytes: textPdf("Contrato", 2, spec) }],
  });
  return showProperties(app);
}

async function showProperties(app: ViewerApp): Promise<Locator> {
  await app.page.keyboard.press("Control+D");
  const dialog = app.page.getByRole("dialog", { name: "Propriedades" });
  await expect(dialog.getByRole("heading", { name: "Documento" })).toBeVisible();
  return dialog;
}

/** O valor da linha `label`. */
const factOf = (dialog: Locator, label: string): Locator =>
  dialog.locator("dt", { hasText: label }).locator("+ dd");

/** Um XMP com `body` dentro da descrição e `attributes` nela. */
const xmp = (body: string, attributes = ""): string => `<?xpacket begin="" id="W5M0"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/"
  xmlns:ua="http://www.aiim.org/pdfua/ns/id/" xmlns:x4="http://www.npes.org/pdfx/ns/id/"
  ${attributes}>${body}</rdf:Description></rdf:RDF></x:xmpmeta>
<?xpacket end="w"?>`;

/** As permissões do PDF com todas menos `denied`, os bits que o autor nega. */
const allBut = (...denied: number[]): number => denied.reduce((flags, bit) => flags & ~bit, -4);

const COPY = 16;
const MODIFY_CONTENTS = 8;
const PRINT_HIGH_QUALITY = 2048;

test("o PDF comum não tem restrição nem declara padrão, e nada disso vira nota", async ({
  app,
}) => {
  const dialog = await openProperties(app, {});
  await expect(factOf(dialog, "Pede senha para abrir")).toHaveText("Não");
  await expect(factOf(dialog, "Restrições do autor")).toHaveText("Nenhuma");
  await expect(factOf(dialog, "Assinaturas digitais")).toHaveText("Nenhuma");
  await expect(factOf(dialog, "Arquivamento (PDF/A)")).toHaveText("Não declara");
  await expect(factOf(dialog, "Idioma")).toHaveText("—");
  await expect(dialog.locator(".property-note")).toHaveCount(0);
});

test("a declaração de PDF/A aparece como declaração, e não como fato conferido", async ({
  app,
}) => {
  const dialog = await openProperties(app, {
    xmp: xmp("<pdfaid:part>3</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance>"),
    catalog: "/Lang (pt-BR) /MarkInfo << /Marked true >>",
  });
  await expect(factOf(dialog, "Arquivamento (PDF/A)")).toHaveText("Diz ser PDF/A-3b");
  await expect(factOf(dialog, "Acessibilidade (PDF/UA)")).toHaveText("Não declara");
  await expect(factOf(dialog, "Marcações para leitor de tela")).toHaveText("Diz ter");
  await expect(factOf(dialog, "Idioma")).toHaveText("português (Brasil)");
  await expect(dialog.getByRole("region", { name: "Padrões" })).toContainText(
    "não confere se ele cumpre o padrão",
  );
});

test("os padrões escritos como atributo também são lidos", async ({ app }) => {
  const dialog = await openProperties(app, {
    xmp: xmp(
      "<x4:GTS_PDFXVersion>PDF/X-4</x4:GTS_PDFXVersion>",
      'pdfaid:part="2" pdfaid:conformance="U" ua:part="1"',
    ),
  });
  await expect(factOf(dialog, "Arquivamento (PDF/A)")).toHaveText("Diz ser PDF/A-2u");
  await expect(factOf(dialog, "Acessibilidade (PDF/UA)")).toHaveText("Diz ser PDF/UA-1");
  await expect(factOf(dialog, "Impressão gráfica (PDF/X)")).toHaveText("Diz ser PDF/X-4");
});

for (const [what, text, answer] of [
  [
    "o nome que o autor inventou",
    xmp("<pdfaid:part>3 aprovado por todos</pdfaid:part>"),
    "Não declara",
  ],
  ["o que se parece com PDF/A noutro namespace", xmp("<part>3</part>"), "Não declara"],
  ["o XMP quebrado", "<x:xmpmeta><aberto>", "Não foi possível ler"],
] as const) {
  test(`${what} não vira padrão declarado`, async ({ app }) => {
    const dialog = await openProperties(app, { xmp: text });
    await expect(factOf(dialog, "Arquivamento (PDF/A)")).toHaveText(answer);
  });
}

test("as restrições do autor aparecem uma a uma, e o que o app não segue é dito", async ({
  app,
}) => {
  const dialog = await openProperties(app, {
    permissions: allBut(COPY, MODIFY_CONTENTS, PRINT_HIGH_QUALITY),
  });
  await expect(factOf(dialog, "Pede senha para abrir")).toHaveText("Não");
  await expect(factOf(dialog, "Imprimir")).toHaveText("Só em baixa qualidade");
  await expect(factOf(dialog, "Copiar texto e imagens")).toHaveText("Não permitido");
  await expect(factOf(dialog, "Alterar o conteúdo")).toHaveText("Não permitido");
  await expect(factOf(dialog, "Comentar")).toHaveText("Permitido");
  const security = dialog.getByRole("region", { name: "Segurança" });
  await expect(security).toContainText("cada programa decide se o segue");
  await expect(security).toContainText("copiar o texto continua possível");
});

test("o documento que só abriu com senha diz isso", async ({ app }) => {
  await app.launch({
    documents: [{ name: "sigiloso.pdf", bytes: textPdf("Sigiloso", 1, { password: "segredo" }) }],
    waitForPage: false,
  });
  await app.page.getByLabel("Senha do documento").fill("segredo");
  await app.page.keyboard.press("Enter");
  await app.waitForPage();
  const dialog = await showProperties(app);
  await expect(factOf(dialog, "Pede senha para abrir")).toHaveText("Sim");
});

test("a assinatura só aparece como conferida depois de conferida", async ({ app }) => {
  const signature: Signature = {
    kind: "signature",
    signer: "Ana Lima",
    reason: null,
    location: null,
    signedAt: null,
    coverage: "whole_document",
  };
  await app.launch({
    documents: [
      { name: "a.pdf", bytes: textPdf("A", 1), signatures: [signature], checks: [goodCheck()] },
    ],
  });
  const dialog = await showProperties(app);
  await expect(factOf(dialog, "Assinaturas digitais")).toHaveText(
    "Este documento tem 1 assinatura digital. A validade ainda não foi conferida.",
  );
  await app.page.keyboard.press("Escape");

  await app.workspace.getByRole("button", { name: "Conferir assinaturas" }).click();
  await expect(app.page.getByRole("dialog").getByRole("listitem")).toContainText("Ana Lima");
  await app.page.keyboard.press("Escape");
  await expect(factOf(await showProperties(app), "Assinaturas digitais")).toContainText(
    "Assinatura conferida",
  );
});

test("na janela estreita, tudo se alcança pelo teclado e nada passa para o lado", async ({
  app,
}) => {
  await app.page.setViewportSize({ width: 720, height: 480 });
  const dialog = await openProperties(app, { permissions: allBut(COPY) });
  const body = dialog.locator(".modal-body");
  const last = factOf(dialog, "Local");
  await expect(last).not.toBeInViewport();
  await body.focus();
  await app.page.keyboard.press("End");
  await expect(last).toBeInViewport();
  expect(await body.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
});
