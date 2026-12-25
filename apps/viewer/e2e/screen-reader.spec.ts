// O que o leitor de tela recebe: a árvore de acessibilidade do navegador, a ordem do Tab e o que
// se anuncia sem que o foco saia do lugar.

import { attachment, expect, listing, test, type ViewerApp } from "./app";
import { requestForm } from "./forms";
import { textPdf } from "./pdf";
import { pageField } from "./view";

const documents = [
  {
    name: "contrato.pdf",
    bytes: textPdf("Contrato", 4),
    listing: listing({ attachments: [attachment()] }),
  },
];

/** O nome do que está em foco. */
const focused = (app: ViewerApp) =>
  app.page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? "");

/** A frase dita a quem não vê a página mudar. */
const spoken = (app: ViewerApp) => app.page.locator("body > .visually-hidden[role=status]");

test("o Tab passa pelos controles na ordem em que eles estão na tela", async ({ app }) => {
  await app.launch({ documents });
  await app.page.locator(".tab.active").focus();
  const stops: string[] = [];
  while (stops.at(-1) !== "Mais opções" && stops.length < 40) {
    await app.page.keyboard.press("Tab");
    stops.push(await focused(app));
  }
  expect(stops).toEqual([
    "Abrir PDF em nova aba",
    "Recentes",
    "Aparência",
    "Tela cheia",
    "Configurações e ajuda",
    "Painel lateral",
    "Página atual",
    "Próxima página",
    "Diminuir zoom",
    "Zoom",
    "Níveis de zoom",
    "Aumentar zoom",
    "Ajustar à largura",
    "Modo de página",
    "Selecionar texto",
    "Mão",
    "Anotar",
    "Buscar no documento",
    "Ocorrência anterior",
    "Próxima ocorrência",
    "Lista de ocorrências",
    "Opções de busca",
    "Imprimir",
    "Anexos do documento: 1",
    "Mais opções",
  ]);
});

test("o menu diz o que cada linha é, e o atalho não entra no nome dela", async ({ app }) => {
  await app.launch({ documents });
  await app.page.getByRole("button", { name: "Modo de página" }).click();
  await expect(app.page.getByRole("menu")).toMatchAriaSnapshot(`
    - menu "Modo de página":
      - group "Rolagem":
        - menuitemradio "Vertical" [checked]
        - menuitemradio "Horizontal"
        - menuitemradio "Várias por linha"
        - menuitemradio "Uma página por vez"
      - separator
      - group "Páginas lado a lado":
        - menuitemradio "Não" [checked]
        - menuitemradio "Em pares"
        - menuitemradio "Em pares, com a capa separada"
      - separator
      - menuitem "Girar à direita"
      - menuitem "Girar à esquerda"
      - separator
      - menuitem "Apresentação"
  `);
  await expect(app.page.getByRole("menuitem", { name: "Girar à direita" })).toHaveAttribute(
    "aria-keyshortcuts",
    "Control+R",
  );
});

test("a página pedida é anunciada, e a que passa ao rolar não", async ({ app }) => {
  await app.launch({ documents });
  await expect(app.workspace.locator(".viewer-container")).toHaveAccessibleName(
    "Documento contrato.pdf",
  );
  await app.page.getByRole("button", { name: "Próxima página" }).click();
  await expect(spoken(app)).toHaveText(/Página 2/);
  await expect(spoken(app), "dita, a frase sai").toHaveText("", { timeout: 6_000 });

  await app.workspace.locator(".viewer-container").hover();
  await app.page.mouse.wheel(0, 1500);
  await expect(pageField(app)).not.toHaveValue("2");
  await app.page.waitForTimeout(700);
  await expect(spoken(app)).toHaveText("");
});

test("cada campo do formulário tem nome, e a opção de um grupo diz qual é", async ({ app }) => {
  await app.launch({ documents: [{ name: "pedido.pdf", bytes: requestForm({ nome: "Ana" }) }] });
  const field = (role: "textbox" | "checkbox" | "combobox" | "radio" | "link", name: string) =>
    app.workspace.locator(".annotationLayer").getByRole(role, { name, exact: true }).first();
  await expect(field("textbox", "nome")).toHaveValue("Ana");
  await expect(field("checkbox", "aceito")).toBeVisible();
  await expect(field("combobox", "estado")).toBeVisible();
  await expect(field("link", "limpar")).toBeVisible();
  await app.page.keyboard.press("End");
  await expect(field("radio", "sexo: M")).toBeVisible();
  await expect(field("radio", "sexo: F")).toBeVisible();
});

test("a gaveta é uma grade, e cada botão diz de que anexo é", async ({ app }) => {
  await app.launch({ documents });
  await app.page.keyboard.press("Control+Shift+A");
  await expect(app.workspace.getByRole("complementary", { name: "Anexos" })).toMatchAriaSnapshot(`
    - complementary "Anexos":
      - heading "Anexos" [level=2]
      - button "Fechar painel"
      - grid "Lista de anexos":
        - row:
          - gridcell:
            - button "nota.xml"
          - gridcell:
            - 'button "Salvar como…: nota.xml"'
          - gridcell:
            - 'button "Mais opções: nota.xml"'
  `);
});

test("o arquivo que não abre é dito na hora, e o painel não se diz aberto", async ({ app }) => {
  await app.launch({
    documents: [{ name: "lixo.pdf", bytes: Buffer.from("isto não é um PDF") }],
    waitForPage: false,
  });
  await expect(app.workspace.getByRole("alert")).toMatchAriaSnapshot(`
    - alert:
      - strong: Não foi possível abrir
      - paragraph: O arquivo está danificado ou não é um PDF válido.
      - button "Fechar aba"
  `);
  await expect(app.page.getByRole("button", { name: "Painel lateral" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
});
