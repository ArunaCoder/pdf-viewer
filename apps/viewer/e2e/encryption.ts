// A senha e as restrições do autor num PDF de teste. Quem as declara é o dicionário de cifra;
// aqui o filtro `Identity` deixa textos e conteúdos às claras: a senha é conferida, e basta.

import { createHash } from "node:crypto";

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
