// A senha e as restrições do autor num PDF de teste. Quem as declara é o dicionário de cifra;
// em `encryptionTrailer`, o filtro `Identity` deixa textos e conteúdos às claras: a senha é
// conferida, e basta a quase todo cenário. `encryptObjects` cifra de verdade.

import { createCipheriv, createHash, randomBytes } from "node:crypto";

const FILE_ID = "0123456789abcdef0123456789abcdef";

/** O que o PDF declara quando o cenário só quer a senha: imprimir é permitido. */
const DEFAULT_PERMISSIONS = -44;

/** O preenchimento da norma, que completa a senha até 32 bytes. */
const PADDING = Buffer.from(
  "28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a",
  "hex",
);

function md5(...parts: Buffer[]): Buffer {
  return createHash("md5").update(Buffer.concat(parts)).digest();
}

function rc4(key: Buffer, data: Buffer): Buffer {
  const state = Array.from({ length: 256 }, (_, index) => index);
  const at = (index: number): number => state[index % 256] ?? 0;
  const swap = (a: number, b: number): void => {
    [state[a], state[b]] = [at(b), at(a)];
  };
  let j = 0;
  for (let i = 0; i < 256; i += 1) {
    j = (j + at(i) + (key[i % key.length] ?? 0)) % 256;
    swap(i, j);
  }
  j = 0;
  return data.map((byte, index) => {
    const i = (index + 1) % 256;
    j = (j + at(i)) % 256;
    swap(i, j);
    return byte ^ at(at(i) + at(j));
  }) as Buffer;
}

/** O que entra no `trailer` para o documento pedir `password` e declarar `permissions`, o `/P`. */
export function encryptionTrailer({
  password = "",
  permissions = DEFAULT_PERMISSIONS,
}: {
  password?: string;
  permissions?: number;
}): string {
  const owner = Buffer.alloc(32, 0x6f);
  const flags = Buffer.alloc(4);
  flags.writeInt32LE(permissions);
  const id = Buffer.from(FILE_ID, "hex");
  const padded = Buffer.concat([Buffer.from(password, "latin1"), PADDING]).subarray(0, 32);
  let key = md5(padded, owner, flags, id);
  for (let round = 0; round < 50; round += 1) key = md5(key);
  let user = md5(PADDING, id);
  for (let round = 0; round < 20; round += 1) {
    user = rc4(key.map((byte) => byte ^ round) as Buffer, user);
  }
  const userEntry = Buffer.concat([user, Buffer.alloc(16)]).toString("hex");
  const dictionary = `<< /Filter /Standard /V 4 /R 4 /Length 128 /P ${permissions} /O <${owner.toString("hex")}> /U <${userEntry}> /CF << >> /StmF /Identity /StrF /Identity >>`;
  return `/Encrypt ${dictionary} /ID [<${FILE_ID}> <${FILE_ID}>]`;
}

// ── AES-256 ─────────────────────────────────────────────────────────────────

const sha256 = (...parts: Buffer[]): Buffer =>
  createHash("sha256").update(Buffer.concat(parts)).digest();

const hexString = (bytes: Buffer): string => `<${bytes.toString("hex")}>`;

/** A chave do arquivo guardada sob a senha, com o que confere a senha. */
function lockKey(fileKey: Buffer, password: Buffer, context: Buffer): [Buffer, Buffer] {
  const [validation, key] = [randomBytes(8), randomBytes(8)];
  const check = Buffer.concat([sha256(password, validation, context), validation, key]);
  const cipher = createCipheriv("aes-256-cbc", sha256(password, key, context), Buffer.alloc(16));
  cipher.setAutoPadding(false);
  return [check, Buffer.concat([cipher.update(fileKey), cipher.final()])];
}

/**
 * Cifra os textos e os conteúdos de cada objeto com AES-256, na derivação simples do nível de
 * extensão 3 da Adobe (`/V 5 /R 5`). Devolve os objetos cifrados e o que entra no `trailer`.
 */
export function encryptObjects(
  bodies: readonly string[],
  password: string,
): { bodies: string[]; trailer: string } {
  const fileKey = randomBytes(32);
  const secret = Buffer.from(password, "utf8");
  const [user, userKey] = lockKey(fileKey, secret, Buffer.alloc(0));
  const [owner, ownerKey] = lockKey(fileKey, secret, user);
  const encrypt = (text: string): Buffer => {
    const iv = randomBytes(16);
    const cipher = createCipheriv("aes-256-cbc", fileKey, iv);
    return Buffer.concat([iv, cipher.update(Buffer.from(text, "latin1")), cipher.final()]);
  };
  const encryptStrings = (text: string): string =>
    text.replace(/\((?:\\.|[^\\()])*\)/g, (string) =>
      hexString(encrypt(string.slice(1, -1).replace(/\\(.)/g, "$1"))),
    );
  const encryptBody = (body: string): string => {
    const match = /^(.*?)\/Length \d+ >>\nstream\n(.*)\nendstream$/s.exec(body);
    if (!match) return encryptStrings(body);
    const [, dictionary = "", content = ""] = match;
    const encrypted = encrypt(content).toString("latin1");
    return `${encryptStrings(dictionary)}/Length ${encrypted.length} >>\nstream\n${encrypted}\nendstream`;
  };
  const handler = [
    "/Filter /Standard /V 5 /R 5 /Length 256 /P -4",
    `/U ${hexString(user)} /UE ${hexString(userKey)}`,
    `/O ${hexString(owner)} /OE ${hexString(ownerKey)} /Perms ${hexString(randomBytes(16))}`,
    "/CF << /StdCF << /CFM /AESV3 /AuthEvent /DocOpen /Length 32 >> >> /StmF /StdCF /StrF /StdCF",
  ];
  return {
    bodies: bodies.map(encryptBody),
    trailer: `/Encrypt << ${handler.join(" ")} >> /ID [<${FILE_ID}> <${FILE_ID}>]`,
  };
}
