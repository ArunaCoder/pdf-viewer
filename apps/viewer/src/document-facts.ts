// O que um PDF diz de si em Propriedades: as restrições do autor, os padrões que ele declara
// seguir e o idioma. Nada disso é conferido, e quem mostra diz isso. Funções puras.

/** Uma linha de Propriedades; `null` é o que o documento não diz. */
export type Fact = [label: string, value: string | null];

/** Os números com que o pdf.js nomeia cada permissão. */
export interface PermissionFlags {
  readonly PRINT: number;
  readonly PRINT_HIGH_QUALITY: number;
  readonly COPY: number;
  readonly MODIFY_CONTENTS: number;
  readonly MODIFY_ANNOTATIONS: number;
  readonly FILL_INTERACTIVE_FORMS: number;
  readonly ASSEMBLE: number;
}

/** O que o autor permite a quem abre sem a senha dele, na ordem em que mais importa. */
export function permissionFacts(allowed: ReadonlySet<number>, flags: PermissionFlags): Fact[] {
  const answer = (...any: number[]): string =>
    any.some((flag) => allowed.has(flag)) ? "Permitido" : "Não permitido";
  const drafts = allowed.has(flags.PRINT) && !allowed.has(flags.PRINT_HIGH_QUALITY);
  return [
    ["Imprimir", drafts ? "Só em baixa qualidade" : answer(flags.PRINT)],
    ["Copiar texto e imagens", answer(flags.COPY)],
    ["Alterar o conteúdo", answer(flags.MODIFY_CONTENTS)],
    ["Comentar", answer(flags.MODIFY_ANNOTATIONS)],
    // Quem pode comentar pode preencher: a norma dá a esta permissão as duas coisas.
    ["Preencher formulário", answer(flags.FILL_INTERACTIVE_FORMS, flags.MODIFY_ANNOTATIONS)],
    ["Inserir, girar e excluir páginas", answer(flags.ASSEMBLE)],
  ];
}

/** Se o autor proíbe alguma coisa. */
export function restricts(allowed: ReadonlySet<number>, flags: PermissionFlags): boolean {
  return permissionFacts(allowed, flags).some(([, value]) => value !== "Permitido");
}

/** Os padrões que o documento declara, pelo nome de cada um; `null` no que ele não declara. */
export interface Standards {
  archive: string | null;
  accessible: string | null;
  press: string | null;
}

const RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const PDF_A = "http://www.aiim.org/pdfa/ns/id/";
const PDF_UA = "http://www.aiim.org/pdfua/ns/id/";
const PDF_X = "http://www.npes.org/pdfx/ns/id/";

/** Metadados reais ocupam poucos kB; com miniatura embutida, algumas centenas. */
const MAX_XMP_CHARS = 4_000_000;

/**
 * Os padrões declarados em `xmp`, o texto dos metadados XMP; sem ele, nenhum. O PDF/X antigo é
 * declarado no dicionário de informações, e vem em `press`.
 */
export function declaredStandards(xmp: string | null, press: unknown): Standards | "unreadable" {
  const old = pressName(typeof press === "string" ? press : null);
  if (xmp === null || xmp.trim() === "") return { archive: null, accessible: null, press: old };
  const data = parseXmp(xmp);
  if (!data) return "unreadable";
  const archive = property(data, PDF_A, "part");
  const accessible = property(data, PDF_UA, "part");
  return {
    archive: archiveName(archive, property(data, PDF_A, "conformance")),
    accessible: accessible !== null && /^[12]$/.test(accessible) ? `PDF/UA-${accessible}` : null,
    press: pressName(property(data, PDF_X, "GTS_PDFXVersion")) ?? old,
  };
}

function parseXmp(xmp: string): Document | null {
  // O XMP não usa DTD, e recusá-la dispensa confiar em como o navegador expande entidades.
  if (xmp.length > MAX_XMP_CHARS || /<!DOCTYPE/i.test(xmp)) return null;
  const text = xmp.slice(xmp.indexOf("<"), xmp.lastIndexOf(">") + 1);
  const data = new DOMParser().parseFromString(text, "text/xml");
  return data.getElementsByTagName("parsererror").length > 0 ? null : data;
}

/** Uma propriedade simples do XMP, que se escreve como elemento ou como atributo. */
function property(data: Document, namespace: string, name: string): string | null {
  const [element] = data.getElementsByTagNameNS(namespace, name);
  if (element) return element.textContent?.trim() ?? null;
  for (const description of data.getElementsByTagNameNS(RDF, "Description")) {
    const value = description.getAttributeNS(namespace, name);
    if (value !== null && value !== "") return value.trim();
  }
  return null;
}

function archiveName(part: string | null, conformance: string | null): string | null {
  if (part === null || !/^[1-4]$/.test(part)) return null;
  const level = conformance !== null && /^[abuef]$/i.test(conformance) ? conformance : "";
  return `PDF/A-${part}${level.toLowerCase()}`;
}

/** O nome do PDF/X só vale se for um deles: o que vier além disso é texto do autor. */
function pressName(declared: string | null): string | null {
  return /^PDF\/X-\d[a-z]{0,2}(?=:|$)/.exec(declared?.trim() ?? "")?.[0] ?? null;
}

/** O nome do idioma em português; o código que não se reconhece fica como veio. */
export function languageName(code: unknown): string | null {
  if (typeof code !== "string" || code.trim() === "") return null;
  try {
    return new Intl.DisplayNames(["pt-BR"], { type: "language" }).of(code.trim()) ?? code;
  } catch {
    return code;
  }
}
