import { readFileSync } from "node:fs";
import { join } from "node:path";

/** A versão do app, que mora só em `[workspace.package]`, no `Cargo.toml` da raiz. */
export function workspaceVersion(repository: string): string {
  const manifest = readFileSync(join(repository, "Cargo.toml"), "utf8");
  const section = manifest.split(/^\[workspace\.package\]$/m)[1]?.split(/^\[/m)[0] ?? "";
  const version = /^version = "(\d+\.\d+\.\d+)"$/m.exec(section)?.[1];
  if (version === undefined) {
    throw new Error("o Cargo.toml da raiz não tem a versão em [workspace.package]");
  }
  return version;
}
