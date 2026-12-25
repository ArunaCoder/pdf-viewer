// Gera os PDFs assinados que os testes do crate `signature-check` conferem, com o `openssl` da
// máquina: `node apps/viewer/scripts/signed-samples.ts`.
//
// As chaves nascem numa pasta temporária e somem com ela: o repositório só guarda os arquivos
// assinados e os certificados da raiz de teste e de um emissor. Rodar de novo troca tudo —
// chaves, certificados e arquivos —, e os testes continuam valendo, porque nenhum depende de um
// valor deles.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const samples = resolve(import.meta.dirname, "../../../crates/signature-check/samples");
const work = mkdtempSync(join(tmpdir(), "assinaturas-"));
// Também quando algo falha no meio: as chaves não podem sobrar.
process.on("exit", () => rmSync(work, { recursive: true, force: true }));

/** O endereço em que o teste de rede fica escutando. Ninguém deve chamar. */
const LISTENER = "http://127.0.0.1:47123";

/** O lugar reservado ao valor da assinatura, em bytes. */
const HOLE_BYTES = 6000;

const path = (name: string): string => join(work, name);

function openssl(...options: string[]): Buffer {
  return execFileSync("openssl", options, { cwd: work, stdio: ["ignore", "pipe", "pipe"] });
}

// ── Certificados ────────────────────────────────────────────────────────────

type KeyKind = { rsa: number } | { curve: string };

interface Person {
  /** O nome dos arquivos dele na pasta temporária. */
  id: string;
}

interface Certificate {
  id: string;
  name: string;
  key?: KeyKind;
  /** Quem emite; ele mesmo, se ninguém. */
  issuer?: Person;
  from?: string;
  to?: string;
  digest?: string;
  extensions: string[];
  /** O endereço de e-mail escrito no próprio nome, e não na extensão que é o lugar dele. */
  email?: string;
}

const SIGNER = [
  "basicConstraints=CA:FALSE",
  "keyUsage=critical,digitalSignature,nonRepudiation",
  "subjectKeyIdentifier=hash",
];
const ISSUER = [
  "basicConstraints=critical,CA:TRUE",
  "keyUsage=critical,keyCertSign,cRLSign",
  "subjectKeyIdentifier=hash",
];
const PERSON = [...SIGNER, "extendedKeyUsage=clientAuth,emailProtection"];

function certificate(options: Certificate): Person {
  const { id, name, key = { rsa: 2048 }, issuer, digest = "sha256", extensions } = options;
  const keyOptions =
    "rsa" in key
      ? ["-algorithm", "RSA", "-pkeyopt", `rsa_keygen_bits:${key.rsa}`]
      : ["-algorithm", "EC", "-pkeyopt", `ec_paramgen_curve:${key.curve}`];
  openssl("genpkey", ...keyOptions, "-out", `${id}.key`);
  const email = options.email === undefined ? "" : `/emailAddress=${options.email}`;
  const subject = `/C=BR/O=Teste do Violeta PDF/CN=${name}${email}`;
  openssl("req", "-new", "-utf8", "-key", `${id}.key`, "-subj", subject, "-out", `${id}.csr`);

  mkdirSync(path(id));
  writeFileSync(path(`${id}/index`), "");
  writeFileSync(
    path(`${id}/ca.cnf`),
    [
      "[ca]",
      "default_ca=it",
      "[it]",
      `database=${id}/index`,
      `new_certs_dir=${id}`,
      "policy=any",
      "unique_subject=no",
      "rand_serial=yes",
      "[any]",
      "countryName=optional",
      "organizationName=optional",
      "commonName=supplied",
      "emailAddress=optional",
    ].join("\n"),
  );
  writeFileSync(path(`${id}/extensions`), extensions.join("\n"));
  const signer = issuer
    ? ["-cert", `${issuer.id}.pem`, "-keyfile", `${issuer.id}.key`]
    : ["-selfsign", "-keyfile", `${id}.key`];
  openssl(
    ...["ca", "-batch", "-notext", "-config", `${id}/ca.cnf`, "-md", digest],
    ...[
      "-startdate",
      options.from ?? "20250101000000Z",
      "-enddate",
      options.to ?? "20350101000000Z",
    ],
    ...["-extfile", `${id}/extensions`, "-in", `${id}.csr`, "-out", `${id}.pem`, ...signer],
  );
  return { id };
}

// ── Assinatura ──────────────────────────────────────────────────────────────

interface Signing {
  signers: Person[];
  format?: "adbe.pkcs7.detached" | "ETSI.CAdES.detached";
  digest?: string;
  /** A data que o arquivo declara. */
  date?: string;
  /** Mais opções do `openssl cms`. */
  options?: string[];
  /** Os certificados que vão junto com o do signatário. */
  chain?: Person[];
}

/** O texto que cada letra fora do ASCII vira na codificação de um PDF. */
const latin1 = (text: string): Buffer => Buffer.from(text, "latin1");

/** Um PDF em revisões, cada uma acrescentada ao fim e assinada. */
class SignedPdf {
  private bytes = latin1("%PDF-1.7\n");
  private previousTable: number | null = null;
  private size = 1;

  append(objects: Array<[number, string]>): void {
    const entries: string[] = [];
    const parts = [this.bytes];
    let at = this.bytes.length;
    for (const [number, body] of objects) {
      const object = latin1(`${number} 0 obj\n${body}\nendobj\n`);
      entries.push(`${number} 1\n${String(at).padStart(10, "0")} 00000 n \n`);
      parts.push(object);
      at += object.length;
      this.size = Math.max(this.size, number + 1);
    }
    const previous = this.previousTable === null ? "" : ` /Prev ${this.previousTable}`;
    parts.push(
      latin1(
        `xref\n0 1\n0000000000 65535 f \n${entries.join("")}` +
          `trailer\n<< /Size ${this.size} /Root 1 0 R${previous} >>\nstartxref\n${at}\n%%EOF\n`,
      ),
    );
    this.previousTable = at;
    this.bytes = Buffer.concat(parts);
  }

  /** Preenche a última assinatura por preencher. */
  sign({
    signers,
    format,
    digest = "sha256",
    options = [],
    chain = [intermediate],
  }: Signing): void {
    const hole = this.bytes.lastIndexOf(`<${"0".repeat(20)}`);
    const end = hole + HOLE_BYTES * 2 + 2;
    const range = this.bytes.lastIndexOf("[0000000000");
    const numbers = [0, hole, end, this.bytes.length - end];
    this.bytes.write(
      `[${numbers.map((number) => String(number).padStart(10, "0")).join(" ")}]`,
      range,
    );

    writeFileSync(
      path("data"),
      Buffer.concat([this.bytes.subarray(0, hole), this.bytes.subarray(end)]),
    );
    writeFileSync(
      path("chain.pem"),
      chain.map(({ id }) => readFileSync(path(`${id}.pem`))).join("\n"),
    );
    const value = openssl(
      ...[
        "cms",
        "-sign",
        "-binary",
        "-in",
        "data",
        "-outform",
        "DER",
        "-md",
        digest,
        "-nosmimecap",
      ],
      ...(chain.length > 0 ? ["-certfile", "chain.pem"] : []),
      ...(format === "ETSI.CAdES.detached" ? ["-cades"] : []),
      ...signers.flatMap(({ id }) => ["-signer", `${id}.pem`, "-inkey", `${id}.key`]),
      ...options,
    );
    if (value.length > HOLE_BYTES) throw new Error(`a assinatura tem ${value.length} bytes`);
    this.bytes.write(value.toString("hex").toUpperCase(), hole + 1);
  }

  save(name: string): void {
    writeFileSync(join(samples, `${name}.pdf`), this.bytes);
  }
}

/** O dicionário da assinatura. O nome declarado nunca é o do certificado, para o teste ver qual aparece. */
function signatureDictionary({
  format = "adbe.pkcs7.detached",
  date = "20260302101500",
}: Signing): string {
  return (
    `<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /${format} /Name (Nome Declarado) ` +
    `/M (D:${date}-03'00') /Reason (Aprovo o parecer) /ByteRange [${Array(4).fill("0000000000").join(" ")}] ` +
    `/Contents <${"0".repeat(HOLE_BYTES * 2)}> >>`
  );
}

const field = (name: string, value: number): string =>
  `<< /Type /Annot /Subtype /Widget /FT /Sig /T (${name}) /Rect [0 0 0 0] /F 132 /P 3 0 R /V ${value} 0 R >>`;

const catalog = (fields: string): string =>
  `<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [${fields}] /SigFlags 3 >> >>`;

const page = (fields: string): string =>
  `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Annots [${fields}] ` +
  "/Resources << /Font << /F1 5 0 R >> >> >>";

const TEXT = "BT /F1 18 Tf 72 760 Td (Parecer favoravel ao pedido.) Tj ET";

function signed(signing: Signing): SignedPdf {
  const pdf = new SignedPdf();
  pdf.append([
    [1, catalog("6 0 R")],
    [2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"],
    [3, page("6 0 R")],
    [4, `<< /Length ${TEXT.length} >>\nstream\n${TEXT}\nendstream`],
    [5, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"],
    [6, field("Assinatura1", 7)],
    [7, signatureDictionary(signing)],
  ]);
  pdf.sign(signing);
  return pdf;
}

// ── Os arquivos ─────────────────────────────────────────────────────────────

rmSync(samples, { recursive: true, force: true });
mkdirSync(samples, { recursive: true });

const root = certificate({
  id: "root",
  name: "Raiz de Teste",
  from: "20200101000000Z",
  to: "20450101000000Z",
  extensions: ISSUER,
});
const intermediate = certificate({
  id: "intermediate",
  name: "Emissor de Teste",
  issuer: root,
  from: "20200101000000Z",
  to: "20440101000000Z",
  extensions: ISSUER,
});
// O emissor que nenhum arquivo traz. É outro para que o Windows não o tenha visto nos demais.
const absent = certificate({
  id: "absent",
  name: "Emissor Ausente",
  issuer: root,
  from: "20200101000000Z",
  to: "20440101000000Z",
  extensions: ISSUER,
});
// O que os testes no Windows põem, enquanto rodam, entre os que ele recusa. Por isso nenhum outro
// arquivo depende dele.
const refused = certificate({
  id: "refused",
  name: "Emissor Recusado",
  issuer: root,
  from: "20200101000000Z",
  to: "20440101000000Z",
  extensions: ISSUER,
});
// Só pode emitir para os endereços de e-mail de um órgão.
const limited = certificate({
  id: "limited",
  name: "Emissor de um Órgão",
  issuer: root,
  from: "20200101000000Z",
  to: "20440101000000Z",
  extensions: [...ISSUER, "nameConstraints=critical,permitted;email:orgao.exemplo"],
});
// Assinado pela raiz, mas com a chave só para assinar documento: o que ele emite não vale.
const clerk = certificate({
  id: "clerk",
  name: "Emissor Sem Poder",
  issuer: root,
  from: "20200101000000Z",
  to: "20440101000000Z",
  extensions: [
    "basicConstraints=critical,CA:TRUE",
    "keyUsage=critical,digitalSignature",
    "subjectKeyIdentifier=hash",
  ],
});
for (const [{ id }, name] of [
  [root, "root"],
  [absent, "absent-issuer"],
  [refused, "refused-issuer"],
] as const) {
  openssl("x509", "-in", `${id}.pem`, "-outform", "DER", "-out", join(samples, `${name}.cer`));
}

const person = (id: string, name: string, extra: Partial<Certificate> = {}): Person =>
  certificate({ id, name, issuer: intermediate, extensions: PERSON, ...extra });

const ana = person("ana", "Ana Lima");
const bruno = person("bruno", "Bruno Reis");
const cades = "ETSI.CAdES.detached";

signed({ signers: [ana] }).save("pkcs7-rsa");
signed({ signers: [ana], format: cades, digest: "sha512" }).save("cades-rsa");
signed({
  signers: [ana],
  options: ["-keyopt", "rsa_padding_mode:pss", "-keyopt", "rsa_pss_saltlen:digest"],
}).save("pkcs7-pss");
for (const [curve, digest] of [
  ["P-256", "sha256"],
  ["P-384", "sha384"],
  ["P-521", "sha512"],
] as const) {
  const id = curve.toLowerCase().replace("-", "");
  const signer = person(id, "Célia Nunes", { key: { curve } });
  signed({ signers: [signer], format: cades, digest }).save(`cades-${id}`);
}

signed({
  signers: [person("expired", "Davi Melo", { from: "20230101000000Z", to: "20240101000000Z" })],
  date: "20230601101500",
}).save("expired");
signed({ signers: [ana], date: "20240601101500" }).save("dated-before");
signed({
  signers: [
    person("server", "servidor.exemplo", {
      extensions: [...SIGNER, "extendedKeyUsage=serverAuth"],
    }),
  ],
}).save("not-for-signing");
signed({
  signers: [
    person("site", "www.exemplo", {
      extensions: [...SIGNER, "extendedKeyUsage=serverAuth,clientAuth"],
    }),
  ],
}).save("site");
// O uso que vale por todos não faz do certificado de um site o de uma pessoa.
signed({
  signers: [
    person("any-site", "www.exemplo", {
      extensions: [...SIGNER, "extendedKeyUsage=serverAuth,anyExtendedKeyUsage"],
    }),
  ],
}).save("site-any-usage");
signed({
  signers: [
    person("client", "Elisa Prado", { extensions: [...SIGNER, "extendedKeyUsage=clientAuth"] }),
  ],
}).save("client-only");
signed({
  signers: [certificate({ id: "self", name: "Ana Lima", extensions: PERSON })],
  chain: [],
}).save("self-signed");
signed({
  signers: [person("fake", "Falso Emitido", { issuer: ana })],
  chain: [ana, intermediate],
}).save("issued-by-a-person");
signed({
  signers: [person("unduly", "Ivo Sales", { issuer: clerk })],
  chain: [clerk],
}).save("issued-without-power");
signed({
  signers: [person("outside", "Lia Matos", { issuer: limited, email: "lia@outro.exemplo" })],
  chain: [limited],
}).save("email-out-of-limits");
signed({ signers: [person("inside", "Rui Lobo", { issuer: limited })], chain: [limited] }).save(
  "issuer-with-limits",
);
const banned = person("banned", "Nara Pires", { issuer: refused });
signed({ signers: [banned], chain: [refused] }).save("refused-issuer");
signed({ signers: [banned], chain: [] }).save("refused-issuer-absent");
signed({ signers: [person("old", "Fábio Costa", { digest: "sha1" })] }).save("old-issuer");
signed({ signers: [person("short", "Gil Souza", { key: { rsa: 1024 } })] }).save("short-key");
signed({ signers: [ana], digest: "sha1" }).save("sha1");
signed({ signers: [ana], digest: "md5" }).save("md5");

signed({ signers: [ana, bruno] }).save("two-signers");
signed({ signers: [ana], options: ["-noattr"] }).save("no-attributes");
signed({ signers: [ana], options: ["-nodetach"] }).save("embedded");
signed({ signers: [ana], options: ["-nocerts"], chain: [] }).save("no-certificate");
signed({ signers: [ana], options: ["-keyid"] }).save("key-id");
signed({ signers: [person("orphan", "Ana Lima", { issuer: absent })], chain: [] }).save(
  "no-issuer",
);

// Sem o emissor junto, e com o endereço de onde baixá-lo.
signed({
  signers: [
    person("network", "Hugo Dias", {
      issuer: absent,
      extensions: [
        ...PERSON,
        `authorityInfoAccess=caIssuers;URI:${LISTENER}/issuer.cer,OCSP;URI:${LISTENER}/ocsp`,
        `crlDistributionPoints=URI:${LISTENER}/list.crl`,
      ],
    }),
  ],
  chain: [],
}).save("network");

const twice = signed({ signers: [ana] });
const second: Signing = { signers: [bruno], format: cades, date: "20260303090000" };
twice.append([
  [1, catalog("6 0 R 8 0 R")],
  [3, page("6 0 R 8 0 R")],
  [8, field("Assinatura2", 9)],
  [9, signatureDictionary(second)],
]);
twice.sign(second);
twice.save("two-signatures");
