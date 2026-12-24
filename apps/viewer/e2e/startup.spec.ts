// O app que não pode iniciar diz por quê, no lugar de uma janela vazia.

import { expect, test } from "./app";

test("com o WebView2 antigo, a tela explica e leva à atualização", async ({ app }) => {
  await app.page.addInitScript(() => {
    Reflect.deleteProperty(Math, "sumPrecise");
  });
  await app.launch();
  await expect(
    app.page.getByRole("heading", { name: "Falta atualizar um componente do Windows" }),
  ).toBeVisible();
  await expect(app.page.getByText(/É preciso a versão \d+ ou mais nova/)).toBeVisible();
  await app.page.getByRole("button", { name: "Abrir a página da Microsoft" }).click();
  const [link] = await app.calls("open_external_link");
  expect(link?.args.url).toContain("https://developer.microsoft.com/");
});

test("se a página da Microsoft não abre, o endereço aparece na tela", async ({ app }) => {
  await app.page.addInitScript(() => {
    Reflect.deleteProperty(Math, "sumPrecise");
  });
  await app.launch({ failures: { open_external_link: "io" } });
  await app.page.getByRole("button", { name: "Abrir a página da Microsoft" }).click();
  await expect(app.page.getByRole("status")).toContainText(
    "https://developer.microsoft.com/microsoft-edge/webview2/",
  );
});

test("a falha ao iniciar aparece, e dá para tentar de novo", async ({ app }) => {
  await app.launch({ failures: { start_session: "internal" } });
  await expect(
    app.page.getByRole("heading", { name: "O Violeta não conseguiu iniciar" }),
  ).toBeVisible();
  const reloaded = app.page.waitForEvent("load");
  await app.page.getByRole("button", { name: "Tentar de novo" }).click();
  await reloaded;
});

for (const theme of ["dark", "light"]) {
  test(`a tela de atualização cabe na janela mínima, no tema ${theme}`, async ({ app }) => {
    await app.page.setViewportSize({ width: 720, height: 480 });
    await app.page.addInitScript((value) => {
      localStorage.setItem("violeta.theme", value);
      Reflect.deleteProperty(Math, "sumPrecise");
    }, theme);
    await app.launch();
    const button = app.page.getByRole("button", { name: "Abrir a página da Microsoft" });
    await button.scrollIntoViewIfNeeded();
    await expect(button).toBeInViewport();
    const overflow = await app.page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(overflow, "nada passa da largura").toBe(false);
  });
}
