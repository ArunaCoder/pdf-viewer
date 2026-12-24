import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { keyId, manifest, plainNotes, refusal, releaseNotes } from "./release.ts";
import { workspaceVersion } from "./version.ts";

const repository = resolve(import.meta.dirname, "../../..");

/** Uma chave pública ou assinatura na forma do minisign, com o número `id` e o resto em zeros. */
function minisign(comment: string, id: number, size: number): string {
  const body = Buffer.concat([Buffer.from("Ed"), Buffer.alloc(8, id), Buffer.alloc(size)]);
  return Buffer.from(`untrusted comment: ${comment}\n${body.toString("base64")}\n`).toString(
    "base64",
  );
}

const publicKey = minisign("minisign public key", 7, 32);

describe("as notas", () => {
  const changelog = [
    "# Novidades",
    "## [Não lançado]",
    "- Ainda não.",
    "## [0.2.0] - 2027-01-10",
    "### Novo",
    "- **Impressão** com o [manual](https://exemplo.com) e `Ctrl+P`.",
    "## [0.1.0] - 2026-11-06",
  ].join("\n\n");

  test("são as da versão pedida, e só elas", () => {
    const notes = releaseNotes(changelog, "0.2.0");
    expect(notes).toMatch(/^### Novo/);
    expect(notes).not.toContain("Ainda não");
    expect(notes).not.toContain("0.1.0");
    expect(plainNotes(notes)).toBe("Novo\n\n- Impressão com o manual e Ctrl+P.");
  });

  test("a versão sem notas não é lançada", () => {
    expect(() => releaseNotes(changelog, "0.1.0")).toThrow("0.1.0");
    expect(() => releaseNotes(changelog, "0.3.0")).toThrow("0.3.0");
  });

  test("a versão de agora tem as dela no CHANGELOG", () => {
    const real = readFileSync(join(repository, "CHANGELOG.md"), "utf8");
    expect(releaseNotes(real, workspaceVersion(repository))).not.toBe("");
  });
});

test("só se lança a etiqueta da versão, com as duas chaves ou sem nenhuma", () => {
  const both = { publicKey, hasPrivateKey: true };
  expect(refusal("v0.2.0", "0.2.0", both)).toBeNull();
  expect(refusal("v0.2.0", "0.2.0", { publicKey: "", hasPrivateKey: false })).toBeNull();
  expect(refusal("v0.2.1", "0.2.0", both)).toContain("0.2.0");
  expect(refusal("v0.2.0", "0.2.0", { publicKey, hasPrivateKey: false })).toContain("segredo");
  expect(refusal("v0.2.0", "0.2.0", { publicKey: "", hasPrivateKey: true })).toContain("pública");
});

describe("o que o app consulta", () => {
  const release = {
    version: "0.2.0",
    notes: "### Novo",
    signature: minisign("signature from tauri secret key", 7, 64),
    publicKey,
    date: new Date("2027-01-10T12:00:00Z"),
  };

  test("aponta para o instalador da própria versão", () => {
    expect(manifest(release)).toEqual({
      version: "0.2.0",
      notes: "Novo",
      pub_date: "2027-01-10T12:00:00.000Z",
      platforms: {
        "windows-x86_64": {
          signature: release.signature,
          url: "https://github.com/ArunaCoder/pdf-viewer/releases/download/v0.2.0/violeta-pdf_0.2.0_x64-setup.exe",
        },
      },
    });
  });

  test("não se monta com a assinatura de outra chave", () => {
    const other = minisign("signature from tauri secret key", 8, 64);
    expect(() => manifest({ ...release, signature: other })).toThrow("não é a do tauri.conf.json");
    expect(() => keyId("não é uma chave")).toThrow();
  });
});
