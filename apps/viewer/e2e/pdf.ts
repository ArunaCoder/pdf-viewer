// Um gerador mínimo de PDF para os testes de interface: cada cenário monta o documento de
// que precisa em memória, sem arquivo binário no repositório e sem dependência nova.

import { deflateSync } from "node:zlib";

import { encryptionTrailer, encryptObjects } from "./encryption";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Um link da página: para outra página do documento (base 1), para um endereço ou com a ação já
 * escrita, por exemplo `/S /Named /N /Print`.
 */
export type PageLink = { rect: Rect } & ({ page: number } | { url: string } | { action: string });

/** O código de um campo, por momento em que ele roda. */
export interface FieldScripts {
  keystroke?: string;
  validate?: string;
  calculate?: string;
  format?: string;
}

export type FormField = { name: string; rect: Rect } & (
  | {
      kind: "text";
      value?: string;
      /** O texto que o arquivo desenha no campo, quando não é o próprio valor. */
      drawn?: string;
      readOnly?: boolean;
      /** Quantas letras cabem nele. */
      maxLength?: number;
      /** Dividido em casas, uma por letra; pede `maxLength`. */
      cells?: boolean;
      multiline?: boolean;
      scripts?: FieldScripts;
    }
  | { kind: "check"; exportValue: string }
  /** O botão que limpa o formulário. */
  | { kind: "reset" }
  | {
      kind: "choice";
      options: string[];
      /** O que está escolhido; mais de um, na que aceita vários. */
      value: string | string[];
      /** A caixa que mostra várias opções; sem isto, a lista que se abre. */
      list?: boolean;
      /** Aceita mais de uma. */
      multiple?: boolean;
      /** Aceita também o que se escrever nela. */
      editable?: boolean;
      /** A opção a que o botão de limpar volta. */
      initial?: string;
      scripts?: FieldScripts;
    }
  | { kind: "signature" }
);

/** Uma anotação feita noutro leitor. */
export interface MarkSpec {
  subtype: "Highlight" | "StrikeOut" | "Text" | "FreeText" | "Square" | "Ink";
  rect: Rect;
  text?: string;
  author?: string;
  /** A data do PDF: `D:20260302100000-03'00'`. */
  date?: string;
  /** De 0 a 1. */
  color?: [number, number, number];
  /** Como as respostas a citam. */
  key?: string;
  /** A `key` da anotação da mesma página que esta responde. */
  replyTo?: string;
  /** O parecer que a resposta dá: "Accepted", "Rejected"… */
  state?: string;
  /** Os bits de `/F`; 2 esconde. */
  flags?: number;
  /** Malformada: os pontos que dizem a forma dela faltam, ou a lista deles está vazia. */
  shape?: "missing" | "empty";
}

/** Uma imagem posta na página. */
export interface PictureSpec {
  rect: Rect;
  /** A fotografia tem meios-tons por toda parte; a digitalização é tinta em papel branco. */
  kind: "photo" | "scan";
  /** Quantos graus ela gira em volta do canto de baixo, à esquerda. */
  tilt?: number;
  /** Desenhada à parte, num grupo de transparência, e não direto na página. */
  grouped?: boolean;
}

export interface PageSpec {
  /** Em pontos; A4 retrato quando ausente. */
  size?: [width: number, height: number];
  lines?: string[];
  pictures?: PictureSpec[];
  links?: PageLink[];
  fields?: FormField[];
  /** Comentários (nota adesiva) ancorados na página; `icon` e `date` como o PDF os escreve. */
  notes?: Array<{ rect: Rect; text: string; icon?: string; date?: string }>;
  /** Anotações de vários tipos, com respostas. */
  marks?: MarkSpec[];
  /** Clipes de arquivo desenhados na página. */
  clips?: Array<{ rect: Rect; name: string }>;
  /** A árvore cita a página, mas ela não está no arquivo: ninguém consegue lê-la. */
  missing?: boolean;
  /** Uma fotografia de página inteira, que não se comprime como texto. */
  photo?: boolean;
  /** Uma imagem preta de página inteira, de 25.000 pixels de lado, em poucos KB. */
  hugeImage?: boolean;
}

export interface OutlineEntry {
  title: string;
  /** Sem página nem `url`, o endereço de fora, o item é só um título. */
  page?: number;
  /** A altura do destino na página, na régua do PDF; sem ela, a página inteira. */
  top?: number;
  url?: string;
  /** A ação já escrita, por exemplo `/S /Named /N /LastPage`. */
  action?: string;
  children?: OutlineEntry[];
}

export interface PdfSpec {
  pages: PageSpec[];
  outline?: OutlineEntry[];
  /** O que o documento pede para mostrar ao abrir, por exemplo `UseOutlines`. */
  pageMode?: string;
  /** A disposição das páginas que ele pede, por exemplo `TwoPageLeft`. */
  pageLayout?: string;
  /** O que ele pede para fazer ao abrir: ir a uma página, ou a ação já escrita. */
  openAction?: { page: number } | string;
  /** O dicionário `/PageLabels` já escrito, por exemplo `<< /Nums [0 << /S /r >>] >>`. */
  pageLabels?: string;
  title?: string;
  /** Os metadados XMP, como eles vão no arquivo. */
  xmp?: string;
  /** Mais entradas do catálogo, já escritas, por exemplo `/Lang (pt-BR)`. */
  catalog?: string;
  /** Os nomes dos arquivos anexados ao documento. */
  attachments?: string[];
  /** Traz uma camada que o próprio documento manda esconder. */
  hiddenLayer?: boolean;
  /** O código que o documento traz para os campos usarem. */
  scripts?: string[];
  /** Se quem abre deve refazer o desenho dos campos, em vez de usar o do arquivo; por padrão, sim. */
  needAppearances?: boolean;
  /** Os campos calculados, pelo nome, na ordem em que as contas são feitas. */
  calculationOrder?: string[];
  /** A senha que abre o documento. */
  password?: string;
  /** Além de pedir `password`, cifra de verdade os textos e os conteúdos, com AES-256. */
  encrypted?: boolean;
  /** As permissões do autor, o valor `/P` do PDF; sozinhas, o documento abre sem pedir senha. */
  permissions?: number;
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

  /** Cifra o que já está na tabela; devolve o que entra no `trailer`. */
  encrypt(password: string): string {
    const { bodies, trailer } = encryptObjects(this.bodies, password);
    this.bodies.splice(0, this.bodies.length, ...bodies);
    return trailer;
  }

  serialize(root: number, info: number, trailer = ""): Buffer {
    let out = "%PDF-1.7\n";
    const offsets = this.bodies.map((body, index) => {
      const offset = out.length;
      out += `${index + 1} 0 obj\n${body}\nendobj\n`;
      return offset;
    });
    const start = out.length;
    const rows = offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`);
    out += `xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n${rows.join("")}`;
    out += `trailer\n<< /Size ${offsets.length + 1} /Root ${root} 0 R /Info ${info} 0 R ${trailer} >>\n`;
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

function additionalActions(scripts: FieldScripts): string {
  const { keystroke, validate, calculate, format } = scripts;
  const actions = Object.entries({ K: keystroke, V: validate, C: calculate, F: format }).flatMap(
    ([key, code]) =>
      code === undefined ? [] : [`/${key} << /S /JavaScript /JS ${literal(code)} >>`],
  );
  return `/AA << ${actions.join(" ")} >>`;
}

/** O desenho de um campo ou de um botão. */
function appearance(table: ObjectTable, { width, height }: Rect, content: string): string {
  const box = `/Type /XObject /Subtype /Form /BBox [0 0 ${width} ${height}]`;
  return `${table.add(stream(content, box))} 0 R`;
}

function textBody(table: ObjectTable, field: FormField & { kind: "text" }): string {
  const { value = "", drawn, readOnly, multiline, cells, maxLength, scripts, rect } = field;
  const text = `/Tx BMC q BT /F1 12 Tf 0 g 2 6 Td ${literal(drawn ?? "")} Tj ET Q EMC`;
  return [
    `/FT /Tx /V ${literal(value)}`,
    `/Ff ${(readOnly ? 1 : 0) + (multiline ? 4096 : 0) + (cells ? 16_777_216 : 0)}`,
    maxLength === undefined ? "" : `/MaxLen ${maxLength}`,
    scripts ? additionalActions(scripts) : "",
    drawn === undefined ? "" : `/AP << /N ${appearance(table, rect, text)} >>`,
  ].join(" ");
}

function fieldBody(table: ObjectTable, field: FormField, page: number): string {
  const base = `/Type /Annot /Subtype /Widget /F 4 /P ${page} 0 R /T ${literal(field.name)} /Rect ${rectangle(field.rect)} /DA (/F1 12 Tf 0 g)`;
  if (field.kind === "text") return `<< ${base} ${textBody(table, field)} >>`;
  if (field.kind === "check") {
    const { exportValue, rect } = field;
    const on = appearance(table, rect, "q 0 g 4 4 12 12 re f Q");
    return `<< ${base} /FT /Btn /V /Off /AS /Off /AP << /N << /${exportValue} ${on} /Off ${appearance(table, rect, "")} >> >> >>`;
  }
  if (field.kind === "reset") {
    return `<< ${base} /FT /Btn /Ff 65536 /MK << /CA (Limpar) /BG [0.8] >> /A << /S /ResetForm >> >>`;
  }
  if (field.kind === "signature") {
    return `<< ${base} /FT /Sig /V << /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange [0 0 0 0] /Contents <00> >> >>`;
  }
  const { list, multiple, editable, initial, scripts } = field;
  const flags = (list ? 0 : 131_072) + (editable ? 262_144 : 0) + (multiple ? 2_097_152 : 0);
  const options = field.options.map(literal).join(" ");
  const value = Array.isArray(field.value)
    ? `[${field.value.map(literal).join(" ")}]`
    : literal(field.value);
  const extra = [
    initial === undefined ? "" : `/DV ${literal(initial)}`,
    scripts ? additionalActions(scripts) : "",
  ].join(" ");
  return `<< ${base} /FT /Ch /Ff ${flags} /Opt [${options}] /V ${value} ${extra} >>`;
}

function linkBody(link: PageLink, pageIds: number[]): string {
  const base = `/Type /Annot /Subtype /Link /Border [0 0 0] /Rect ${rectangle(link.rect)}`;
  if ("url" in link) return `<< ${base} /A << /S /URI /URI ${literal(link.url)} >> >>`;
  if ("action" in link) return `<< ${base} /A << ${link.action} >> >>`;
  return `<< ${base} /Dest [${pageIds[link.page - 1]} 0 R /Fit] >>`;
}

function embeddedFile(table: ObjectTable, name: string): number {
  const file = table.add(stream("conteudo do anexo", "/Type /EmbeddedFile"));
  return table.add(`<< /Type /Filespec /F ${literal(name)} /EF << /F ${file} 0 R >> >>`);
}

/** O que `spec` põe no catálogo e que não é das páginas. */
function documentEntries(table: ObjectTable, spec: PdfSpec): string[] {
  const parts: string[] = [];
  if (spec.pageLabels) parts.push(`/PageLabels ${spec.pageLabels}`);
  const names: string[] = [];
  if (spec.attachments) {
    const files = spec.attachments.map(
      (name) => `${literal(name)} ${embeddedFile(table, name)} 0 R`,
    );
    names.push(`/EmbeddedFiles << /Names [${files.join(" ")}] >>`);
  }
  if (spec.scripts) {
    const codes = spec.scripts.map(
      (code, index) => `(codigo${index}) << /S /JavaScript /JS ${literal(code)} >>`,
    );
    names.push(`/JavaScript << /Names [${codes.join(" ")}] >>`);
  }
  if (names.length > 0) parts.push(`/Names << ${names.join(" ")} >>`);
  if (spec.hiddenLayer) {
    const layer = table.add("<< /Type /OCG /Name (Rascunho) >>");
    parts.push(`/OCProperties << /OCGs [${layer} 0 R] /D << /OFF [${layer} 0 R] >> >>`);
  }
  if (spec.xmp) {
    parts.push(`/Metadata ${table.add(stream(spec.xmp, "/Type /Metadata /Subtype /XML"))} 0 R`);
  }
  if (spec.catalog) parts.push(spec.catalog);
  return parts;
}

/** O que `spec` põe no catálogo sobre como o documento se abre. */
function openingEntries(spec: PdfSpec, pageIds: number[]): string[] {
  const parts: string[] = [];
  if (spec.pageMode) parts.push(`/PageMode /${spec.pageMode}`);
  if (spec.pageLayout) parts.push(`/PageLayout /${spec.pageLayout}`);
  if (typeof spec.openAction === "string") parts.push(`/OpenAction ${spec.openAction}`);
  else if (spec.openAction) {
    parts.push(`/OpenAction [${pageIds[spec.openAction.page - 1]} 0 R /XYZ null null 4]`);
  }
  return parts;
}

function clipBody(table: ObjectTable, clip: { rect: Rect; name: string }): string {
  const spec = embeddedFile(table, clip.name);
  return `<< /Type /Annot /Subtype /FileAttachment /Name /Paperclip /Rect ${rectangle(clip.rect)} /FS ${spec} 0 R >>`;
}

function markIds(table: ObjectTable, marks: MarkSpec[]): number[] {
  const ids = marks.map(() => table.reserve());
  marks.forEach((mark, index) => {
    const parent = marks.findIndex(({ key }) => key !== undefined && key === mark.replyTo);
    const reply = parent < 0 ? "" : `/IRT ${ids[parent]} 0 R /RT /R`;
    table.set(ids[index] ?? 0, `<< ${markBody(mark)} ${reply} >>`);
  });
  return ids;
}

function markBody(mark: MarkSpec): string {
  const { text = "", author = "Ana", date = "D:20260302100000-03'00'", flags = 4 } = mark;
  const { x, y, width, height } = mark.rect;
  const [left, right, top] = [x, x + width, y + height];
  const parts = [
    `/Type /Annot /Subtype /${mark.subtype} /Rect ${rectangle(mark.rect)} /F ${flags}`,
    `/T ${literal(author)} /Contents ${literal(text)} /M (${date}) /DA (/F1 12 Tf 0 g)`,
  ];
  if (mark.color) parts.push(`/C [${mark.color.join(" ")}]`);
  const { subtype, shape } = mark;
  if (!shape && (subtype === "Highlight" || subtype === "StrikeOut")) {
    parts.push(`/QuadPoints [${[left, top, right, top, left, y, right, y].join(" ")}]`);
  }
  if (subtype === "Ink" && shape !== "missing") {
    const points = shape === "empty" ? [] : [x, y, right, top, right, y];
    parts.push(`/InkList [[${points.join(" ")}]]`);
  }
  if (mark.state) parts.push(`/StateModel (Review) /State (${mark.state})`);
  return parts.join(" ");
}

/** A entrada que diz aonde o item leva; vazia no que é só um título. */
function outlineTarget({ page, top, url, action }: OutlineEntry, pageIds: number[]): string {
  if (page !== undefined) {
    const kind = top === undefined ? "/Fit" : `/XYZ 0 ${top} null`;
    return `/Dest [${pageIds[page - 1]} 0 R ${kind}]`;
  }
  if (url !== undefined) return `/A << /S /URI /URI ${literal(url)} >>`;
  return action === undefined ? "" : `/A << ${action} >>`;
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
      outlineTarget(entry, pageIds),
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

/** Os pontos de uma fotografia sem nada que se repita, sempre os mesmos. */
function photo(side: number): string {
  let seed = 7;
  let pixels = "";
  for (let index = 0; index < side * side * 3; index += 1) {
    seed = (seed * 16_807) % 2_147_483_647;
    pixels += String.fromCharCode(seed % 256);
  }
  return stream(
    pixels,
    `/Type /XObject /Subtype /Image /Width ${side} /Height ${side} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Interpolate true`,
  );
}

/** Uma imagem quadrada, preta, de um bit por pixel: o lado cresce, e o arquivo quase não. */
function blackImage(side: number): string {
  const pixels = deflateSync(Buffer.alloc(Math.ceil(side / 8) * side));
  return stream(
    pixels.toString("latin1"),
    `/Type /XObject /Subtype /Image /Width ${side} /Height ${side} /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /FlateDecode`,
  );
}

/** Uma imagem de 64 pontos de lado: `at` diz a cor de cada um. */
function image(at: (x: number, y: number) => [red: number, green: number, blue: number]): string {
  const side = 64;
  const pixels = Array.from({ length: side * side }, (_, index) =>
    String.fromCharCode(...at(index % side, Math.floor(index / side))),
  ).join("");
  return stream(
    pixels,
    `/Type /XObject /Subtype /Image /Width ${side} /Height ${side} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Interpolate true`,
  );
}

const PICTURES = {
  photo: () => image((x, y) => [220 - x - y, 100 - y, 60 - Math.floor(x / 2)]),
  scan: () => image((_, y) => (y % 8 === 4 ? [20, 20, 20] : [250, 250, 250])),
};

/** As imagens da página: a entrada delas nos recursos e o que as desenha, por baixo do texto. */
function pageImages(
  table: ObjectTable,
  page: PageSpec,
  width: number,
  height: number,
): { resources: string; paint: string } {
  const names: string[] = [];
  const paint: string[] = [];
  const cover = page.photo ? photo(400) : page.hugeImage ? blackImage(25_000) : null;
  if (cover !== null) {
    names.push(`/Cover ${table.add(cover)} 0 R`);
    paint.push(`q ${width} 0 0 ${height} 0 0 cm /Cover Do Q`);
  }
  for (const [index, { rect, kind, tilt = 0, grouped }] of (page.pictures ?? []).entries()) {
    const picture = `/Picture${index} ${table.add(PICTURES[kind]())} 0 R`;
    const [across, up] = [Math.cos((tilt * Math.PI) / 180), Math.sin((tilt * Math.PI) / 180)];
    const matrix = [
      rect.width * across,
      rect.width * up,
      -rect.height * up,
      rect.height * across,
      rect.x,
      rect.y,
    ];
    const drawn = `q ${matrix.map((value) => value.toFixed(3)).join(" ")} cm /Picture${index} Do Q`;
    if (grouped) {
      const group = stream(
        drawn,
        `/Type /XObject /Subtype /Form /BBox ${rectangle(rect)} /Group << /S /Transparency /I true >> /Resources << /XObject << ${picture} >> >>`,
      );
      names.push(`/Group${index} ${table.add(group)} 0 R`);
      // Opaco, o grupo seria desenhado direto na página.
      paint.push(`q /Faded gs /Group${index} Do Q`);
    } else {
      names.push(picture);
      paint.push(drawn);
    }
  }
  if (names.length === 0) return { resources: "", paint: "" };
  return {
    resources: `/XObject << ${names.join(" ")} >> /ExtGState << /Faded << /ca 0.99 >> >>`,
    paint: `${paint.join("\n")}\n`,
  };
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
    const text = pageContent(page.lines ?? [], height);
    const images = pageImages(table, page, width, height);
    const content = table.add(stream(images.paint + text));
    const fields = (page.fields ?? []).map((field) => table.add(fieldBody(table, field, own)));
    fieldIds.push(...fields);
    const annotations = [
      ...fields,
      ...(page.links ?? []).map((link) => table.add(linkBody(link, pageIds))),
      ...(page.clips ?? []).map((clip) => table.add(clipBody(table, clip))),
      ...markIds(table, page.marks ?? []),
      ...(page.notes ?? []).map((note) =>
        table.add(
          `<< /Type /Annot /Subtype /Text /Name /${note.icon ?? "Note"} /T (Ana) /M (${note.date ?? "D:20260302100000-03'00'"}) /Rect ${rectangle(note.rect)} /Contents ${literal(note.text)} >>`,
        ),
      ),
    ];
    table.set(
      own,
      `<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /Font << /F1 ${font} 0 R >> ${images.resources} >> /Contents ${content} 0 R /Annots [${annotations.map((id) => `${id} 0 R`).join(" ")}] >>`,
    );
  });
  const kids = pageIds.map((id, index) => `${spec.pages[index]?.missing ? 9999 : id} 0 R`);
  table.set(tree, `<< /Type /Pages /Count ${pageIds.length} /Kids [${kids.join(" ")}] >>`);
  const parts = [
    `/Type /Catalog /Pages ${tree} 0 R`,
    ...documentEntries(table, spec),
    ...openingEntries(spec, pageIds),
  ];
  if (spec.outline && spec.outline.length > 0) {
    const outline = table.reserve();
    const { first, last } = outlineLevel(table, spec.outline, outline, pageIds);
    table.set(outline, `<< /Type /Outlines /First ${first} 0 R /Last ${last} 0 R >>`);
    parts.push(`/Outlines ${outline} 0 R`);
  }
  if (fieldIds.length > 0) {
    const refs = fieldIds.map((id) => `${id} 0 R`).join(" ");
    const fieldNames = spec.pages.flatMap(({ fields = [] }) => fields.map(({ name }) => name));
    const order = (spec.calculationOrder ?? [])
      .map((name) => `${fieldIds[fieldNames.indexOf(name)]} 0 R`)
      .join(" ");
    const isSigned = spec.pages.some((page) =>
      page.fields?.some(({ kind }) => kind === "signature"),
    );
    parts.push(
      `/AcroForm << /NeedAppearances ${spec.needAppearances ?? true} /SigFlags ${isSigned ? 3 : 0}/DA (/F1 12 Tf 0 g) /DR << /Font << /F1 ${font} 0 R >> >> /Fields [${refs}] /CO [${order}] >>`,
    );
  }
  table.set(catalog, `<< ${parts.join(" ")} >>`);
  const info = table.add(`<< /Title ${literal(spec.title ?? "Documento de teste")} >>`);
  if (spec.encrypted) return table.serialize(catalog, info, table.encrypt(spec.password ?? ""));
  const protectedFile = spec.password !== undefined || spec.permissions !== undefined;
  return table.serialize(catalog, info, protectedFile ? encryptionTrailer(spec) : "");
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
