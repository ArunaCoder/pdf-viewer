// A prova do instalador num Windows de verdade: instala em silêncio, abre um PDF, reinstala por
// cima e desinstala, com outro programa como leitor padrão de PDF do começo ao fim.
//
//   node apps/viewer/scripts/installer-test.ts <instalador.exe> <pasta do installer.nsi>
//
// Mexe no registro e na pasta de programas de quem o roda, e por isso só anda numa máquina
// descartável (`CI` definido), sem o Violeta instalado.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { workspaceVersion } from "./version.ts";

const [setupArgument, scriptFolder] = process.argv.slice(2);
if (setupArgument === undefined || scriptFolder === undefined) {
  throw new Error("uso: installer-test.ts <instalador.exe> <pasta do installer.nsi>");
}
if (process.env.CI === undefined) {
  throw new Error("só numa máquina descartável: o teste instala, desinstala e mexe no registro");
}
const setup = resolve(setupArgument);
const repository = resolve(import.meta.dirname, "../../..");

const CLASSES = "HKCU\\Software\\Classes";
const PDF = `${CLASSES}\\.pdf`;
const OPEN_WITH = `${PDF}\\OpenWithProgids`;
const PDF_CLASS = "VioletaPDF.Document.1";
const PRODUCT = "HKCU\\Software\\Violeta\\Violeta PDF";
const CAPABILITIES = `${PRODUCT}\\Capabilities`;
const REGISTERED = "HKCU\\Software\\RegisteredApplications";
const UNINSTALL = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Violeta PDF";
const OTHER_READER = "OutroLeitor.Document";
const OLD_CLASS = "Documento PDF";

const localData = variable("LOCALAPPDATA");
const installed = join(localData, "Violeta PDF");
const executable = join(installed, "violeta-pdf.exe");
const oldExecutable = join(installed, "pdf-viewer.exe");
const log = join(localData, "com.violeta.pdfviewer", "logs", "viewer.log");
const shortcuts = [
  join(variable("APPDATA"), "Microsoft\\Windows\\Start Menu\\Programs\\Violeta PDF.lnk"),
  join(variable("USERPROFILE"), "Desktop\\Violeta PDF.lnk"),
];

function variable(name: string): string {
  const value = process.env[name];
  assert.ok(value, `a variável ${name} deveria existir`);
  return value;
}

/** A chave inteira como o `reg query` a mostra, ou `null` se ela não existe. */
function keyDump(key: string): string | null {
  const query = spawnSync("reg", ["query", key, "/s"], { encoding: "latin1" });
  return query.status === 0 ? query.stdout.trim() : null;
}

/** O texto de um valor (sem nome, o padrão da chave), ou `null` se ele não existe. */
function value(key: string, name?: string): string | null {
  const which = name === undefined ? ["/ve"] : ["/v", name];
  const query = spawnSync("reg", ["query", key, ...which], { encoding: "latin1" });
  return query.status === 0
    ? (/REG_SZ[ \t]*(.*?)\r?$/m.exec(query.stdout)?.[1]?.trim() ?? null)
    : null;
}

function setValue(key: string, name: string | null, data: string): void {
  const which = name === null ? ["/ve"] : ["/v", name];
  execFileSync("reg", ["add", key, ...which, "/t", "REG_SZ", "/d", data, "/f"]);
}

function deleteKey(key: string): void {
  spawnSync("reg", ["delete", key, "/f"]);
}

/** O instalador com prazo: uma pergunta na tela, que ninguém responde, vira falha com nome. */
function install(): void {
  const run = spawnSync(setup, ["/S"], { timeout: 5 * 60_000 });
  assert.equal(run.error, undefined, "o instalador deveria terminar sozinho em silêncio");
  assert.equal(run.status, 0, "o instalador deveria terminar sem erro");
}

async function until(done: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (!done()) {
    assert.ok(Date.now() < deadline, `${what}: passou um minuto e nada`);
    await sleep(250);
  }
}

function step(name: string): void {
  console.log(`- ${name}`);
}

function assertInstalled(): void {
  for (const file of [
    executable,
    join(installed, "uninstall.exe"),
    join(installed, "documento.ico"),
    join(installed, "licenca.txt"),
    join(installed, "licencas-de-terceiros.txt"),
    ...shortcuts,
  ]) {
    assert.ok(existsSync(file), `deveria existir: ${file}`);
  }
  for (const shortcut of shortcuts) {
    const bytes = readFileSync(shortcut);
    assert.ok(
      bytes.includes("violeta-pdf.exe") || bytes.includes(utf16("violeta-pdf.exe")),
      `o atalho deveria apontar para o programa: ${shortcut}`,
    );
  }

  assert.equal(value(UNINSTALL, "DisplayName"), "Violeta PDF");
  assert.equal(value(UNINSTALL, "Publisher"), "Violeta");
  assert.equal(value(UNINSTALL, "DisplayVersion"), workspaceVersion(repository));

  assert.equal(value(`${CLASSES}\\${PDF_CLASS}`), "Documento PDF");
  assert.equal(
    value(`${CLASSES}\\${PDF_CLASS}\\shell\\open\\command`),
    `"${executable}" "%1"`,
    "o comando de abrir deveria trazer os dois caminhos entre aspas",
  );
  assert.equal(
    value(`${CLASSES}\\${PDF_CLASS}\\DefaultIcon`),
    `"${join(installed, "documento.ico")}"`,
  );
  assert.equal(value(OPEN_WITH, PDF_CLASS), "", "deveria aparecer em Abrir com");
  assert.equal(
    value(REGISTERED, "Violeta PDF"),
    "Software\\Violeta\\Violeta PDF\\Capabilities",
    "deveria aparecer em Configurações > Aplicativos padrão",
  );
  assert.equal(value(`${CAPABILITIES}\\FileAssociations`, ".pdf"), PDF_CLASS);
  assert.match(
    value(PRODUCT, "Installer Language") ?? "",
    /^(1046|1033)$/,
    "sem o idioma guardado, a desinstalação abriria perguntando a língua",
  );

  assert.equal(value(PDF), OTHER_READER, "o leitor padrão de PDF é de quem já era");
  assert.equal(value(OPEN_WITH, OTHER_READER), "", "o outro leitor segue em Abrir com");
}

function utf16(text: string): Buffer {
  return Buffer.from(text, "utf16le");
}

/** Um idioma sem um dos textos cai em silêncio num texto vazio na tela do instalador. */
function assertLanguages(folder: string): void {
  const script = readFileSync(join(folder, "installer.nsi"), "utf8");
  const languages = [...script.matchAll(/^!insertmacro MUI_LANGUAGE "(.+)"/gm)].map(
    (match) => match[1],
  );
  // O NSIS segue a língua do Windows, e sem ela na lista fica com a primeira.
  assert.deepEqual(languages, ["English", "PortugueseBR"], "português, com inglês de reserva");
  const names = (language: string) => {
    // Sem `^`: o bundler põe um BOM antes da primeira linha.
    const text = readFileSync(join(folder, `${language}.nsh`), "utf8");
    return [...text.matchAll(/LangString (\S+) \$\{LANG_/g)].map((match) => match[1]).sort();
  };
  const english = names("English");
  assert.ok(english.length > 0, "os textos em inglês deveriam ter sido lidos");
  assert.deepEqual(names("PortugueseBR"), english, "os dois idiomas têm os mesmos textos");
}

/** Abre um PDF pelo comando que o Windows usaria, e espera o programa se apresentar no log. */
async function assertOpensDocument(): Promise<void> {
  const document = join(tmpdir(), "violeta teste", "um documento.pdf");
  mkdirSync(join(document, ".."), { recursive: true });
  copyFileSync(join(repository, "crates/pdf-attachments/tests/corpus/xref-stream.pdf"), document);
  const command = value(`${CLASSES}\\${PDF_CLASS}\\shell\\open\\command`);
  const program = /^"([^"]+)" "%1"$/.exec(command ?? "")?.[1];
  assert.ok(program, "o comando de abrir deveria ter sido lido");
  const app = spawn(program, [document], { stdio: "ignore" });
  try {
    await until(() => existsSync(log) && readFileSync(log, "utf8").includes("webview2"), log);
    const text = readFileSync(log, "utf8");
    assert.match(text, new RegExp(`violeta-pdf ${workspaceVersion(repository)}`));
    assert.doesNotMatch(text, /um documento/, "o log não leva nome de documento");
  } finally {
    app.kill();
    await until(() => app.exitCode !== null || app.signalCode !== null, "o programa fechar");
    rmSync(join(document, ".."), { recursive: true, force: true });
  }
}

async function uninstall(): Promise<void> {
  spawnSync(join(installed, "uninstall.exe"), ["/S"], { timeout: 60_000 });
  // O desinstalador se copia para a pasta temporária e volta na hora; quem trabalha é a cópia, e
  // a última coisa que ela apaga é a chave do programa.
  await until(() => !existsSync(installed) && keyDump(PRODUCT) === null, "a desinstalação");
}

function assertUninstalled(before: string | null): void {
  for (const shortcut of shortcuts) {
    assert.ok(!existsSync(shortcut), `o atalho deveria ter saído: ${shortcut}`);
  }
  assert.equal(keyDump(`${CLASSES}\\${PDF_CLASS}`), null, "a classe deveria ter saído");
  assert.equal(keyDump(`${CLASSES}\\${OLD_CLASS}`), null, "a classe antiga também");
  assert.equal(keyDump(UNINSTALL), null, "não está mais na lista de programas");
  assert.equal(value(REGISTERED, "Violeta PDF"), null, "não é mais um leitor registrado");
  assert.equal(keyDump(PDF), before, "o .pdf deveria estar como antes da instalação");
}

/** O que a primeira versão deixava: o `.pdf` tomado, e o leitor anterior guardado num valor. */
function plantOldVersion(): void {
  mkdirSync(installed, { recursive: true });
  writeFileSync(oldExecutable, "");
  setValue(UNINSTALL, "MainBinaryName", "pdf-viewer.exe");
  setValue(`${CLASSES}\\${OLD_CLASS}\\shell\\open\\command`, null, `"${oldExecutable}" "%1"`);
  setValue(PDF, `${OLD_CLASS}_backup`, OTHER_READER);
  setValue(PDF, null, OLD_CLASS);
}

assert.equal(keyDump(UNINSTALL), null, "o Violeta já está instalado nesta máquina");

step("idiomas do instalador");
assertLanguages(scriptFolder);

deleteKey(PDF);
setValue(PDF, null, OTHER_READER);
setValue(OPEN_WITH, OTHER_READER, "");
const planted = keyDump(PDF);
try {
  step("instalação em silêncio, com outro leitor como padrão");
  install();
  assertInstalled();
  const bytes = readFileSync(executable);
  for (const text of ["Violeta PDF", "© 2026 Violeta. Todos os direitos reservados."]) {
    assert.ok(bytes.includes(utf16(text)), `as propriedades do executável dizem: ${text}`);
  }

  step("abrir um PDF pelo comando registrado");
  await assertOpensDocument();

  step("reinstalação por cima");
  const first = [PDF, PRODUCT, `${CLASSES}\\${PDF_CLASS}`].map(keyDump);
  install();
  assertInstalled();
  assert.deepEqual([PDF, PRODUCT, `${CLASSES}\\${PDF_CLASS}`].map(keyDump), first);

  step("desinstalação");
  await uninstall();
  assertUninstalled(planted);

  step("atualização da primeira versão, que tomava o .pdf");
  plantOldVersion();
  install();
  assertInstalled();
  assert.ok(!existsSync(oldExecutable), "o executável com o nome antigo deveria ter saído");
  assert.equal(keyDump(`${CLASSES}\\${OLD_CLASS}`), null, "a classe antiga deveria ter saído");
  await uninstall();
  assertUninstalled(planted);

  step("o .pdf sem mais ninguém não deixa chave vazia para trás");
  deleteKey(PDF);
  install();
  await uninstall();
  assertUninstalled(null);
} finally {
  deleteKey(PDF);
}
console.log("instalador: tudo certo");
