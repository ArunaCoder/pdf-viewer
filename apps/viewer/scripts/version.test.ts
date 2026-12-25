import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";
import { workspaceVersion } from "./version.ts";

const repository = resolve(import.meta.dirname, "../../..");

function json(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(repository, path), "utf8"));
}

test("a versão mora só no Cargo.toml da raiz", () => {
  expect(workspaceVersion(repository)).toMatch(/^\d+\.\d+\.\d+$/);
  // Sem ela aqui, o Tauri usa a do pacote Rust, e o npm não exige nenhuma de pacote privado.
  expect(json("apps/viewer/src-tauri/tauri.conf.json")).not.toHaveProperty("version");
  expect(json("apps/viewer/package.json")).not.toHaveProperty("version");
  expect(json("package.json")).not.toHaveProperty("version");
});

test("o instalador traz a editora, e não o nome de uma pessoa", () => {
  const config = json("apps/viewer/src-tauri/tauri.conf.json");
  expect(config).toMatchObject({
    productName: "Violeta PDF",
    mainBinaryName: "violeta-pdf",
    // Trocá-lo abandonaria as preferências e o histórico de quem já usa o app.
    identifier: "com.violeta.pdfviewer",
    bundle: { publisher: "Violeta", copyright: "© 2026 Violeta. Todos os direitos reservados." },
  });
});
