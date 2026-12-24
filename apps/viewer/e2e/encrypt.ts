// A cifragem de um PDF de teste por senha: AES-256 com a derivação simples do nível de
// extensão 3 da Adobe (`/V 5 /R 5`), que o pdf.js lê e regrava como qualquer outra.

import { createCipheriv, createHash, randomBytes } from "node:crypto";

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
 * Cifra os textos e os conteúdos de cada objeto. Devolve os objetos cifrados e o que entra
 * no `trailer`.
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
  const id = hexString(randomBytes(16));
  return {
    bodies: bodies.map(encryptBody),
    trailer: `/Encrypt << ${handler.join(" ")} >> /ID [${id} ${id}]`,
  };
}
