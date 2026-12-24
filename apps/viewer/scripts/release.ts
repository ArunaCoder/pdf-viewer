// O lançamento: confere o que a etiqueta promete e prepara o que a página de versões recebe.
// Quem o roda é o `.github/workflows/release.yml`.
//
//   node apps/viewer/scripts/release.ts check <etiqueta>       a etiqueta, as notas e as chaves
//   node apps/viewer/scripts/release.ts notes                  as notas da versão, em Markdown
//   node apps/viewer/scripts/release.ts pack <instalador> <pasta>   o instalador com o nome final
//   node apps/viewer/scripts/release.ts manifest <pasta>       o `latest.json` que o app consulta
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { workspaceVersion } from "./version.ts";

const RELEASES = "https://github.com/ArunaCoder/pdf-viewer/releases/download";

/** O que o `CHANGELOG.md` diz da versão. */
export function releaseNotes(changelog: string, version: string): string {
  const sections = changelog.split(/^## /m).slice(1);
  const section = sections.find((one) => one.startsWith(`[${version}] - `));
  const notes = section?.replace(/^.*/, "").trim();
  if (!notes) throw new Error(`o CHANGELOG.md não diz o que há na versão ${version}`);
  return notes;
}

/** As notas como o app as mostra, sem a marcação. */
export function plainNotes(notes: string): string {
  return notes
    .replace(/^#+ /gm, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|`/g, "");
}

export function installerName(version: string): string {
  return `violeta-pdf_${version}_x64-setup.exe`;
}

/** Por que a etiqueta não pode ser lançada, ou `null` se pode. */
export function refusal(
  tag: string,
  version: string,
  { publicKey, hasPrivateKey }: { publicKey: string; hasPrivateKey: boolean },
): string | null {
  if (tag !== `v${version}`) {
    return `a etiqueta é ${tag}, e a versão no Cargo.toml é ${version}`;
  }
  if (publicKey !== "" && !hasPrivateKey) {
    return "o app espera versões assinadas, e falta o segredo TAURI_SIGNING_PRIVATE_KEY: quem já o tem não receberia esta";
  }
  if (publicKey === "" && hasPrivateKey) {
    return "há o segredo TAURI_SIGNING_PRIVATE_KEY, e falta a chave pública no tauri.conf.json: quem instalasse esta versão nunca receberia as próximas";
  }
  return null;
}

/**
 * O número da chave, numa chave pública ou numa assinatura do minisign: na segunda linha do
 * texto, depois dos dois bytes que dizem o algoritmo.
 */
export function keyId(encoded: string): string {
  const line = Buffer.from(encoded, "base64").toString("utf8").split("\n")[1] ?? "";
  const id = Buffer.from(line, "base64").subarray(2, 10);
  if (id.length !== 8) throw new Error("isto não é uma chave nem uma assinatura do atualizador");
  return id.toString("hex");
}

export interface Release {
  version: string;
  notes: string;
  signature: string;
  publicKey: string;
  date: Date;
}

/** O que o app lê para saber se há versão nova. */
export function manifest({ version, notes, signature, publicKey, date }: Release): object {
  if (keyId(signature) !== keyId(publicKey)) {
    throw new Error("o instalador foi assinado com uma chave que não é a do tauri.conf.json");
  }
  return {
    version,
    notes: plainNotes(notes),
    pub_date: date.toISOString(),
    platforms: {
      "windows-x86_64": {
        signature,
        url: `${RELEASES}/v${version}/${installerName(version)}`,
      },
    },
  };
}

function run([command, ...args]: string[]): void {
  const repository = resolve(import.meta.dirname, "../../..");
  const version = workspaceVersion(repository);
  const notes = releaseNotes(readFileSync(join(repository, "CHANGELOG.md"), "utf8"), version);
  const config = JSON.parse(
    readFileSync(join(repository, "apps/viewer/src-tauri/tauri.conf.json"), "utf8"),
  ) as { plugins: { updater: { pubkey: string } } };
  const publicKey = config.plugins.updater.pubkey;
  const [first = "", second = ""] = args;
  switch (command) {
    case "check": {
      const hasPrivateKey = process.env.HAS_PRIVATE_KEY === "true";
      const reason = refusal(first, version, { publicKey, hasPrivateKey });
      if (reason !== null) throw new Error(reason);
      break;
    }
    case "notes":
      process.stdout.write(`${notes}\n`);
      break;
    case "pack":
      mkdirSync(second, { recursive: true });
      copyFileSync(first, join(second, installerName(version)));
      break;
    case "manifest": {
      const signatureFile = join(first, `${installerName(version)}.sig`);
      const signature = readFileSync(signatureFile, "utf8").trim();
      const latest = manifest({ version, notes, signature, publicKey, date: new Date() });
      writeFileSync(join(first, "latest.json"), `${JSON.stringify(latest, null, 2)}\n`);
      // Ela vai dentro do `latest.json`.
      rmSync(signatureFile);
      break;
    }
    default:
      throw new Error(`não conheço ${command ?? "o pedido vazio"}`);
  }
}

if (import.meta.main) run(process.argv.slice(2));
