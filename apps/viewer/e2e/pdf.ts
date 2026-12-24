// Um gerador mínimo de PDF para os testes de interface: cada cenário monta o documento de
// que precisa em memória, sem arquivo binário no repositório e sem dependência nova.

import { createHash } from "node:crypto";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Um link da página: para outra página do documento (base 1) ou para um endereço. */
export type PageLink = { rect: Rect } & ({ page: number } | { url: string });

export type FormField = { name: string; rect: Rect } & (
  | { kind: "text"; value?: string }
  | { kind: "choice"; options: string[]; value: string }
);

export interface PageSpec {
  /** Em pontos; A4 retrato quando ausente. */
  size?: [width: number, height: number];
  lines?: string[];
  links?: PageLink[];
  fields?: FormField[];
  /** Comentários (nota adesiva) ancorados na página. */
  notes?: Array<{ rect: Rect; text: string }>;
  /** Clipes de arquivo desenhados na página. */
  clips?: Array<{ rect: Rect; name: string }>;
  /** A árvore cita a página, mas ela não está no arquivo: ninguém consegue lê-la. */
  missing?: boolean;
}

export interface OutlineEntry {
  title: string;
  page: number;
  children?: OutlineEntry[];
}

export interface PdfSpec {
  pages: PageSpec[];
  outline?: OutlineEntry[];
  /** O dicionário `/PageLabels` já escrito, por exemplo `<< /Nums [0 << /S /r >>] >>`. */
  pageLabels?: string;
  title?: string;
  /** A senha que abre o documento. */
  password?: string;
}

const A4: [number, number] = [595, 842];

/** Os objetos do arquivo, numerados na ordem em que são reservados. */
class ObjectTable {
  private readonly bodies: string[] = [];

  reserve(): number {
    this.bodies.push("");
    return this.bodies.length;
  }

  set(id: number, body: string): void {
    this.bodies[id - 1] = body;
  }

  add(body: string): number {
    const id = this.reserve();
    this.set(id, body);
    return id;
  }

  serialize(root: number, info: number, extra = ""): Buffer {
    let out = "%PDF-1.7\n";
    const offsets = this.bodies.map((body, index) => {
      const offset = out.length;
      out += `${index + 1} 0 obj\n${body}\nendobj\n`;
      return offset;
    });
    const start = out.length;
    const rows = offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`);
    out += `xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n${rows.join("")}`;
    out += `trailer\n<< /Size ${offsets.length + 1} /Root ${root} 0 R /Info ${info} 0 R ${extra}>>\n`;
    out += `startxref\n${start}\n%%EOF\n`;
    // Um caractere por byte: é o que mantém os deslocamentos da tabela certos.
    return Buffer.from(out, "latin1");
  }
}

/** Um texto literal do PDF; só Latin-1, que é o que a fonte dos testes desenha. */
function literal(text: string): string {
  return `(${text.replace(/[\\()]/g, (char) => `\\${char}`)})`;
}

function rectangle({ x, y, width, height }: Rect): string {
  return `[${x} ${y} ${x + width} ${y + height}]`;
}

function stream(content: string, dictionary = ""): string {
  return `<< ${dictionary} /Length ${content.length} >>\nstream\n${content}\nendstream`;
}

function pageContent(lines: string[], height: number): string {
  const body = lines.map((line) => `${literal(line)} Tj T*`).join("\n");
  return `BT /F1 12 Tf 18 TL 60 ${height - 70} Td\n${body}\nET`;
}

function fieldBody(field: FormField, page: number): string {
  const base = `/Type /Annot /Subtype /Widget /F 4 /P ${page} 0 R /T ${literal(field.name)} /Rect ${rectangle(field.rect)} /DA (/F1 12 Tf 0 g)`;
  if (field.kind === "text") return `<< ${base} /FT /Tx /V ${literal(field.value ?? "")} >>`;
  const options = field.options.map(literal).join(" ");
  return `<< ${base} /FT /Ch /Ff 131072 /Opt [${options}] /V ${literal(field.value)} >>`;
}

function linkBody(link: PageLink, pageIds: number[]): string {
  const base = `/Type /Annot /Subtype /Link /Border [0 0 0] /Rect ${rectangle(link.rect)}`;
  if ("url" in link) return `<< ${base} /A << /S /URI /URI ${literal(link.url)} >> >>`;
  return `<< ${base} /Dest [${pageIds[link.page - 1]} 0 R /Fit] >>`;
}

function clipBody(table: ObjectTable, clip: { rect: Rect; name: string }): string {
  const file = table.add(stream("conteudo do anexo", "/Type /EmbeddedFile"));
  const spec = table.add(`<< /Type /Filespec /F ${literal(clip.name)} /EF << /F ${file} 0 R >> >>`);
  return `<< /Type /Annot /Subtype /FileAttachment /Name /Paperclip /Rect ${rectangle(clip.rect)} /FS ${spec} 0 R >>`;
}

function outlineLevel(
  table: ObjectTable,
  entries: OutlineEntry[],
  parent: number,
  pageIds: number[],
): { first: number; last: number } {
  const ids = entries.map(() => table.reserve());
  entries.forEach((entry, index) => {
    const parts = [
      `/Title ${literal(entry.title)}`,
      `/Parent ${parent} 0 R`,
      `/Dest [${pageIds[entry.page - 1]} 0 R /Fit]`,
    ];
    if (index > 0) parts.push(`/Prev ${ids[index - 1]} 0 R`);
    if (index < ids.length - 1) parts.push(`/Next ${ids[index + 1]} 0 R`);
    const own = ids[index] ?? 0;
    if (entry.children && entry.children.length > 0) {
      const { first, last } = outlineLevel(table, entry.children, own, pageIds);
      parts.push(`/First ${first} 0 R /Last ${last} 0 R /Count ${entry.children.length}`);
    }
    table.set(own, `<< ${parts.join(" ")} >>`);
  });
  return { first: ids[0] ?? 0, last: ids.at(-1) ?? 0 };
}

// ── Senha ───────────────────────────────────────────────────────────────────

const FILE_ID = "00112233445566778899aabbccddeeff";
const PERMISSIONS = -44;
/** O preenchimento de senha da ISO 32000, 7.6.4.3.2. */
const PADDING = Buffer.from(
  "28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a",
  "hex",
);

function md5(...parts: Buffer[]): Buffer {
  return createHash("md5").update(Buffer.concat(parts)).digest();
}

function rc4(key: Buffer, data: Buffer): Buffer {
  const state = Array.from({ length: 256 }, (_, index) => index);
  const at = (index: number): number => state[index] ?? 0;
  const swap = (a: number, b: number): void => {
    const kept = at(a);
    state[a] = at(b);
    state[b] = kept;
  };
  let j = 0;
  for (let i = 0; i < 256; i += 1) {
    j = (j + at(i) + (key[i % key.length] ?? 0)) & 255;
    swap(i, j);
  }
  let i = 0;
  j = 0;
  return Buffer.from(
    data.map((byte) => {
      i = (i + 1) & 255;
      j = (j + at(i)) & 255;
      swap(i, j);
      return byte ^ at((at(i) + at(j)) & 255);
    }),
  );
}

/**
 * O dicionário `/Encrypt` que exige a senha para abrir. O filtro é o `Identity`: a senha é
 * conferida, mas o conteúdo fica legível, que é o bastante para testar o pedido dela.
 */
function encryption(password: string): string {
  const id = Buffer.from(FILE_ID, "hex");
  const owner = Buffer.alloc(32, 7);
  const permissions = Buffer.alloc(4);
  permissions.writeInt32LE(PERMISSIONS);
  const padded = Buffer.concat([Buffer.from(password, "latin1"), PADDING]).subarray(0, 32);
  let key = md5(padded, owner, permissions, id);
  for (let round = 0; round < 50; round += 1) key = md5(key);
  let user = rc4(key, md5(PADDING, id));
  for (let round = 1; round < 20; round += 1) {
    user = rc4(Buffer.from(key.map((byte) => byte ^ round)), user);
  }
  const hex = (bytes: Buffer): string => `<${bytes.toString("hex")}>`;
  return `<< /Filter /Standard /V 4 /R 4 /Length 128 /P ${PERMISSIONS} /O ${hex(owner)} /U ${hex(Buffer.concat([user, Buffer.alloc(16)]))} /CF << /StdCF << /CFM /V2 /AuthEvent /DocOpen /Length 16 >> >> /StmF /Identity /StrF /Identity >>`;
}

/** Os bytes do PDF descrito. */
export function buildPdf(spec: PdfSpec): Buffer {
  const table = new ObjectTable();
  const catalog = table.reserve();
  const tree = table.reserve();
  const font = table.add(
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
  );
  const pageIds = spec.pages.map(() => table.reserve());
  const fieldIds: number[] = [];
  spec.pages.forEach((page, index) => {
    const own = pageIds[index] ?? 0;
    const [width, height] = page.size ?? A4;
    const content = table.add(stream(pageContent(page.lines ?? [], height)));
    const fields = (page.fields ?? []).map((field) => table.add(fieldBody(field, own)));
    fieldIds.push(...fields);
    const annotations = [
      ...fields,
      ...(page.links ?? []).map((link) => table.add(linkBody(link, pageIds))),
      ...(page.clips ?? []).map((clip) => table.add(clipBody(table, clip))),
      ...(page.notes ?? []).map((note) =>
        table.add(
          `<< /Type /Annot /Subtype /Text /Name /Note /T (Ana) /M (D:20260302100000-03'00') /Rect ${rectangle(note.rect)} /Contents ${literal(note.text)} >>`,
        ),
      ),
    ];
    table.set(
      own,
      `<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R /Annots [${annotations.map((id) => `${id} 0 R`).join(" ")}] >>`,
    );
  });
  const kids = pageIds.map((id, index) => `${spec.pages[index]?.missing ? 9999 : id} 0 R`);
  table.set(tree, `<< /Type /Pages /Count ${pageIds.length} /Kids [${kids.join(" ")}] >>`);
  const parts = [`/Type /Catalog /Pages ${tree} 0 R`];
  if (spec.outline && spec.outline.length > 0) {
    const outline = table.reserve();
    const { first, last } = outlineLevel(table, spec.outline, outline, pageIds);
    table.set(outline, `<< /Type /Outlines /First ${first} 0 R /Last ${last} 0 R >>`);
    parts.push(`/Outlines ${outline} 0 R`);
  }
  if (spec.pageLabels) parts.push(`/PageLabels ${spec.pageLabels}`);
  if (fieldIds.length > 0) {
    const refs = fieldIds.map((id) => `${id} 0 R`).join(" ");
    parts.push(
      `/AcroForm << /NeedAppearances true /DA (/F1 12 Tf 0 g) /DR << /Font << /F1 ${font} 0 R >> >> /Fields [${refs}] >>`,
    );
  }
  table.set(catalog, `<< ${parts.join(" ")} >>`);
  const info = table.add(`<< /Title ${literal(spec.title ?? "Documento de teste")} >>`);
  if (spec.password === undefined) return table.serialize(catalog, info);
  const encrypt = table.add(encryption(spec.password));
  return table.serialize(catalog, info, `/Encrypt ${encrypt} 0 R /ID [<${FILE_ID}> <${FILE_ID}>] `);
}

/** Um documento de `count` páginas de texto; cada uma diz `<name>, página <n>`. */
export function textPdf(name: string, count: number, extra: Partial<PdfSpec> = {}): Buffer {
  const pages = Array.from({ length: count }, (_, index) => ({
    lines: [
      `${name}, página ${index + 1}`,
      ...Array.from({ length: 30 }, () => "A operação de crédito exige verificação de limites."),
    ],
  }));
  return buildPdf({ pages, ...extra });
}
