// Temporário: abre o mesmo PDF muitas vezes e conta como estava a primeira página que não
// apareceu. Sai da branch antes do merge.
import { appendFileSync } from "node:fs";

import { test } from "./app";
import { textPdf } from "./pdf";

const bytes = textPdf("Longo", 150);

for (let index = 0; index < Number(process.env.HUNT_ROUNDS ?? 20); index += 1) {
  test(`abre ${index}`, async ({ app }) => {
    test.setTimeout(60_000);
    const logs: string[] = [];
    app.page.on("console", (message) => logs.push(message.text().slice(0, 300)));
    app.page.on("pageerror", (error) => logs.push(`erro: ${error.message}`));
    const pending = new Set<string>();
    app.page.on("request", (request) => pending.add(request.url().slice(0, 160)));
    for (const event of ["requestfinished", "requestfailed"] as const) {
      app.page.on(event, (request) => pending.delete(request.url().slice(0, 160)));
    }
    const start = Date.now();
    await app.launch({ documents: [{ name: "longo.pdf", bytes }], waitForPage: false });
    const canvas = app.workspace.locator(".page canvas").first();
    const seen = await canvas.waitFor({ timeout: 6_000 }).then(
      () => Date.now() - start,
      () => -1,
    );
    let state = "";
    if (seen < 0) {
      state = await app.page.evaluate(async () => {
        const page = document.querySelector<HTMLElement>(".workspace.active .page");
        const area = document.querySelector<HTMLElement>(".workspace.active .viewer-container");
        const frames = await new Promise<boolean>((resolve) => {
          requestAnimationFrame(() => resolve(true));
          setTimeout(() => resolve(false), 2000);
        });
        const wrapper = page?.querySelector(".canvasWrapper");
        return JSON.stringify({
          classes: page?.className,
          loaded: page?.dataset.loaded,
          failure: page?.dataset.failure,
          wrapper: wrapper?.innerHTML.slice(0, 100),
          layers: [...(page?.children ?? [])].map(({ className }) => className),
          drawn: [...document.querySelectorAll(".workspace.active .page")].flatMap((div, at) =>
            div.querySelector("canvas") ? [at + 1] : [],
          ),
          thumbs: document.querySelectorAll(".thumb-frame.ready").length,
          fonts: [...document.fonts].map(({ family, status }) => `${family}:${status}`),
          frames,
          visibility: document.visibilityState,
          area: [area?.scrollTop, area?.clientHeight, area?.clientWidth],
        });
      });
      const late = await canvas.waitFor({ timeout: 10_000 }).then(
        () => Date.now() - start,
        () => -1,
      );
      state += ` depois=${late} pedidos=${JSON.stringify([...pending])} log=${JSON.stringify(logs)}`;
      if (late < 0) {
        await app.page.mouse.move(700, 400);
        await app.page.mouse.wheel(0, 40);
        const nudged = await canvas.waitFor({ timeout: 5_000 }).then(
          () => true,
          () => false,
        );
        state += ` rolando=${nudged}`;
      }
    }
    appendFileSync(process.env.HUNT_LOG ?? "hunt.txt", `${seen} ${state}\n`);
  });
}
