// Escreve `public/licenses.txt`: o que o app instalado traz de outros autores, com a licença de
// cada um. É o que a tela Sobre mostra e o que o instalador grava ao lado do programa.
//
//   npm run licenses           escreve o arquivo
//   npm run licenses:check     reprova se ele não é o que estes `Cargo.lock` e `package-lock.json`
//                              pedem (parte do `npm run gate`)
//
// Entra o que vai no app para Windows: as crates ligadas ao executável — sem as que só rodam na
// compilação —, os pacotes npm que não são de desenvolvimento, os recursos do pdf.js e o que o
// instalador põe junto.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { allowsApacheAlone } from "./spdx.ts";

const viewer = resolve(import.meta.dirname, "..");
const repository = resolve(viewer, "../..");
const output = join(viewer, "public/licenses.txt");
const texts = join(import.meta.dirname, "license-texts");
const modules = join(viewer, "node_modules");

const TARGET = "x86_64-pc-windows-msvc";

interface Component {
  name: string;
  version: string;
  license: string;
  source: string;
  /** Os textos que têm de ir junto; vazio quando basta a Apache-2.0, impressa uma vez. */
  texts: string[];
}

/** A crate publicada sem o texto da licença, e o arquivo em que ele está. */
const TEXT_ELSEWHERE: Record<string, { crate: string } | { file: string }> = {
  "alloc-stdlib": { crate: "alloc-no-stdlib" },
  "webview2-com": { file: "webview2-com.txt" },
  "webview2-com-sys": { file: "webview2-com.txt" },
};

function read(path: string): string {
  return readFileSync(path, "utf8")
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+$/gm, "")
    .trim();
}

const APACHE = read(join(modules, "pdfjs-dist/LICENSE"));

/** O mesmo texto com outra quebra de linha é o mesmo texto. */
function sameness(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function isApache(text: string): boolean {
  return /^Apache License Version 2\.0, January 2004/.test(sameness(text));
}

function byName(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** Os textos de licença e os avisos na raiz de um pacote. */
function licenseFiles(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.endsWith(".spdx"))
    .map(({ name }) => name)
    .filter((name) => /^(licen[cs]e|copying|copyright|unlicense|notice)/i.test(name))
    .sort(byName)
    .map((name) => read(join(folder, name)));
}

// ── As crates ───────────────────────────────────────────────────────────────

interface Package {
  name: string;
  version: string;
  license: string | null;
  /** `null` na crate deste repositório. */
  source: string | null;
  manifest_path: string;
}

function cargo(...args: string[]): string {
  const maxBuffer = 64 * 1024 * 1024;
  return execFileSync("cargo", args, { cwd: repository, encoding: "utf8", maxBuffer });
}

/**
 * As crates que o executável liga. Quem as diz é o `cargo tree`, que separa as opções pedidas
 * por quem só roda na compilação; o `metadata`, que sabe onde está cada uma, as mistura.
 */
function linkedPackages(packages: Package[]): Package[] {
  const tree = cargo(
    ...["tree", "--locked", "-p", "pdf-viewer", "--target", TARGET],
    ...["-e", "normal,no-proc-macro", "--prefix", "none", "-f", "{p}"],
  );
  const linked = new Set(tree.split("\n").map((one) => one.split(" ", 2).join(" ")));
  return packages.filter(
    ({ name, version, source }) => source !== null && linked.has(`${name} v${version}`),
  );
}

function crates(): Component[] {
  const { packages } = JSON.parse(
    cargo("metadata", "--locked", "--format-version", "1", "--filter-platform", TARGET),
  ) as { packages: Package[] };
  const ownTexts = ({ name, manifest_path }: Package): string[] => {
    const own = licenseFiles(dirname(manifest_path));
    const elsewhere = TEXT_ELSEWHERE[name];
    if (own.length > 0 || elsewhere === undefined) return own;
    if ("file" in elsewhere) return [read(join(texts, elsewhere.file))];
    const other = packages.find((one) => one.name === elsewhere.crate);
    return other === undefined ? [] : licenseFiles(dirname(other.manifest_path));
  };
  return linkedPackages(packages)
    .sort((a, b) => byName(a.name, b.name) || byName(a.version, b.version))
    .map((one) => {
      if (one.license === null) throw new Error(`${one.name} não declara a licença`);
      const { name, version, license } = one;
      const apache = allowsApacheAlone(license);
      const found = apache
        ? ownTexts(one).filter((text) => /^notice/i.test(text) && !isApache(text))
        : ownTexts(one);
      if (!apache && found.length === 0) {
        throw new Error(`${name} ${version} veio sem o texto da ${license}: vide TEXT_ELSEWHERE`);
      }
      const source = `https://crates.io/crates/${name}/${version}`;
      return { name, version, license: license.replaceAll("/", " OR "), source, texts: found };
    });
}

// ── O webview ───────────────────────────────────────────────────────────────

interface Locked {
  version: string;
  license?: string;
  dev?: boolean;
  optional?: boolean;
}

function npmPackages(): Component[] {
  const lock = JSON.parse(readFileSync(join(viewer, "package-lock.json"), "utf8")) as {
    packages: Record<string, Locked>;
  };
  return Object.entries(lock.packages)
    .filter(([path, { dev, optional }]) => path !== "" && !dev && !optional)
    .map(([path, { version, license }]) => {
      const name = path.replace(/^node_modules\//, "");
      if (license === undefined || !allowsApacheAlone(license)) {
        throw new Error(`${name} pede o texto da licença dele: ${license ?? "sem licença"}`);
      }
      return { name, version, license, source: `https://www.npmjs.com/package/${name}`, texts: [] };
    });
}

/** A versão instalada de um pacote de desenvolvimento que deixa um trecho seu no app. */
function lockedVersion(name: string): string {
  const { version } = JSON.parse(readFileSync(join(modules, name, "package.json"), "utf8")) as {
    version: string;
  };
  return version;
}

/** O que o pdf.js traz sem o arquivo de licença, e o arquivo em que ela está. */
const PDFJS_TEXT_ELSEWHERE = [
  { title: "QuickJS", file: "quickjs.txt" },
  { title: "pdf.js.quickjs", file: "quickjs-pdfjs.txt" },
];

/** O que vem dentro do pdf.js, cada parte com o arquivo de licença que ele traz. */
function pdfjsResources(): Array<{ title: string; text: string }> {
  const root = join(modules, "pdfjs-dist");
  return ["cmaps", "standard_fonts", "wasm", "iccs"].flatMap((folder) => {
    const files = readdirSync(join(root, folder)).filter((name) => name.startsWith("LICENSE"));
    if (files.length === 0) throw new Error(`pdf.js: ${folder} veio sem licença`);
    return files.sort(byName).map((name) => ({
      title: `pdf.js, ${folder}/${name}`,
      text: read(join(root, folder, name)),
    }));
  });
}

function rustVersion(): string {
  const toolchain = readFileSync(join(repository, "rust-toolchain.toml"), "utf8");
  const version = /^channel = "(.+)"$/m.exec(toolchain)?.[1];
  if (version === undefined) throw new Error("rust-toolchain.toml sem a versão");
  return version;
}

// ── O arquivo ───────────────────────────────────────────────────────────────

const RULE = "=".repeat(80);

function line({ name, version, license, source }: Component): string {
  return `  ${name} ${version} — ${license} — ${source}`;
}

function render(): string {
  const rust: Component[] = crates();
  const web = npmPackages();
  const sections = new Map<string, { titles: string[]; text: string }>();
  const add = (title: string, text: string): void => {
    if (isApache(text)) return;
    const key = sameness(text);
    const section = sections.get(key) ?? { titles: [], text };
    section.titles.push(title);
    sections.set(key, section);
  };
  for (const { title, text } of pdfjsResources()) add(title, text);
  for (const { title, file } of PDFJS_TEXT_ELSEWHERE) add(title, read(join(texts, file)));
  const vite = read(join(modules, "vite/LICENSE.md")).split("# Licenses of bundled")[0] ?? "";
  add(`Vite ${lockedVersion("vite")}`, vite.trim());
  add("NSIS", read(join(texts, "nsis.txt")));
  add("Microsoft Edge WebView2 SDK", read(join(texts, "webview2-sdk.txt")));
  for (const { name, version, texts: own } of rust) {
    for (const text of own) add(`${name} ${version}`, text);
  }

  const parts = [
    "VIOLETA PDF — SOFTWARE DE TERCEIROS",
    `O Violeta PDF é feito com software de outros autores, que continua sob a licença de cada um.
Nada na licença do Violeta PDF restringe os direitos que elas dão. Primeiro vem a lista do que
está no programa instalado; depois, os textos das licenças.`,
    "1. O QUE DESENHA AS PÁGINAS E A JANELA",
    web.map(line).join("\n"),
    `O pdf.js traz dentro dele o Fluent (Apache-2.0, https://github.com/projectfluent/fluent.js) e os
recursos das pastas cmaps, standard_fonts, wasm e iccs, com as licenças impressas adiante. As
fontes Liberation estão sob a GPL-2.0, com exceção para os documentos que as usam, e o
código-fonte delas está em https://github.com/liberationfonts/liberation-1.7-fonts. O
interpretador dos cálculos de formulário é o QuickJS (MIT, https://github.com/bellard/quickjs),
na forma que a Mozilla lhe dá (MIT, https://github.com/mozilla/pdf.js.quickjs).

O Violeta PDF altera três arquivos do pdf.js. Em pdf.worker.min.mjs, a contagem das páginas de um
PDF danificado segue adiante depois da página que não se lê, em vez de parar nela; o número de um
campo sem desenho sai no formato do campo, e nada se desenha quando o formato não dá texto; a
lista diz tudo o que está escolhido nela e se aceita o que não está entre as opções; e o documento
fechado no meio da leitura não espera pelo que já tinha pedido. Em pdf.sandbox.mjs, os cálculos de
formulário leem, conferem e escrevem número e data à brasileira, e as opções de uma lista ficam
como o arquivo as traz. Em pdf.mjs, que vai dentro de um dos arquivos da pasta assets, o lugar de
cada imagem é anotado também dentro de um grupo de transparência, e com mais precisão; e o campo de
formulário redesenhado ou limpo mostra o que está guardado nele. Os três dizem que foram alterados,
e as mudanças estão em apps/viewer/vite.config.ts e apps/viewer/scripts/pdfjs-sandbox.ts, no
repositório do Violeta PDF (https://github.com/ArunaCoder/pdf-viewer).

O programa que monta estes arquivos, o Vite, deixa neles um trecho seu.`,
    "2. O QUE ESTÁ NO EXECUTÁVEL",
    `  Biblioteca padrão do Rust ${rustVersion()} — MIT OR Apache-2.0 — https://github.com/rust-lang/rust
  Microsoft Edge WebView2 SDK — BSD-3-Clause — https://www.nuget.org/packages/Microsoft.Web.WebView2`,
    rust.map(line).join("\n"),
    `O código-fonte de cada componente, na versão usada e sem alteração, está no endereço ao lado do
nome. É de lá que se obtém o dos componentes sob a MPL-2.0.`,
    "3. O QUE ESTÁ NO INSTALADOR",
    `  NSIS — zlib/libpng, bzip2 e CPL-1.0 — https://nsis.sourceforge.io
  nsis_tauri_utils — MIT OR Apache-2.0 — https://github.com/tauri-apps/nsis-tauri-utils`,
    "4. OS TEXTOS",
    `Quando um componente oferece a Apache License 2.0 entre as opções, é sob ela que ele está aqui, e
o texto dela, o primeiro, vale para todos eles.`,
    `${RULE}\nApache License 2.0\n${RULE}\n\n${APACHE}`,
    ...[...sections.values()].map(
      ({ titles, text }) => `${RULE}\n${titles.join("\n")}\n${RULE}\n\n${text}`,
    ),
  ];
  return `${parts.join("\n\n")}\n`;
}

const expected = render();
if (process.argv.includes("--check")) {
  const current = existsSync(output) ? readFileSync(output, "utf8") : "";
  if (current !== expected) {
    console.error("licenses.txt não corresponde às dependências: rode `npm run licenses`.");
    process.exitCode = 1;
  }
} else {
  writeFileSync(output, expected);
}
