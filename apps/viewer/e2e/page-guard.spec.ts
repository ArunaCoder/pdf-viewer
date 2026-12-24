// O que a página não pode fazer nem se um documento conseguir executar algo nela. A régua é a
// CSP do `tauri.conf.json`, que o servidor dos testes também aplica.

import { expect, test } from "./app";

test("a CSP recusa estilo, script e worker que não vieram do pacote", async ({ app }) => {
  await app.launch();
  const refused = await app.page.evaluate(async () => {
    const add = (tag: string, fields: object): void =>
      document.body.append(Object.assign(document.createElement(tag), fields));
    add("style", { textContent: "body { opacity: 0.5 }" });
    add("script", { textContent: "document.body.dataset.injected = 'sim'" });
    const url = URL.createObjectURL(new Blob([""], { type: "text/javascript" }));
    try {
      new Worker(url);
    } catch {
      // Conforme a versão do motor, a recusa também chega como exceção.
    }
    add("img", { src: "https://exemplo.invalid/pixel.png" });
    await fetch("https://exemplo.invalid/").catch(() => null);
    await new Promise((resolve) => setTimeout(resolve, 200));
    return {
      directives: window.cspViolations.splice(0).map((violation) => violation.split(":")[0]),
      opacity: getComputedStyle(document.body).opacity,
      injected: document.body.dataset.injected,
    };
  });
  expect(new Set(refused.directives)).toEqual(
    new Set(["style-src-elem", "script-src-elem", "worker-src", "img-src", "connect-src"]),
  );
  expect(refused.opacity).toBe("1");
  expect(refused.injected).toBeUndefined();
});
