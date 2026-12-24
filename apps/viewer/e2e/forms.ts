// Um formulário como os dos órgãos públicos: o requerimento na primeira página e a declaração
// na última, onde o nome e o aceite se repetem. Dois deles são o mesmo modelo, com os mesmos
// números de objeto e os mesmos nomes de campo, e é aí que dois documentos poderiam se misturar.

import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

export interface FormValues {
  nome: string;
  aceito: boolean;
  /** `null` é nenhum dos dois marcado. */
  sexo: "M" | "F" | null;
  estado: string;
}

export const BLANK: FormValues = { nome: "", aceito: false, sexo: null, estado: "PE" };

const STATES = ["PE", "MG", "SP"];

function stream(content: string, dictionary = ""): string {
  return `<< ${dictionary} /Length ${content.length} >>\nstream\n${content}\nendstream`;
}

/** Um widget com a posição e o pai; `body` é o que muda de um para outro. */
function widget(page: number, rect: string, body: string): string {
  return `<< /Type /Annot /Subtype /Widget /F 4 /P ${page} 0 R /Rect [${rect}] ${body} >>`;
}

function mark(on: string, state: string | null, parent: number): string {
  return `/Parent ${parent} 0 R /AS /${state === on ? on : "Off"} /MK << /CA (4) >> /AP << /N << /${on} 15 0 R /Off 16 0 R >> >>`;
}

/** Os bytes do formulário, já com `values` preenchidos e `gap` páginas em branco no meio. */
export function requestForm(values: Partial<FormValues> = {}, gap = 0): Buffer {
  const { nome, aceito, sexo, estado } = { ...BLANK, ...values };
  const accepted = aceito ? "Sim" : "Off";
  const page = (annotations: number[], content: number): string =>
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents ${content} 0 R /Annots [${annotations.map((id) => `${id} 0 R`).join(" ")}] >>`;
  const box = "/Type /XObject /Subtype /Form /BBox [0 0 20 20]";
  const blank = Array.from({ length: gap }, (_, index) => 21 + index);
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R /AcroForm << /NeedAppearances true /DA (/F1 12 Tf 0 g) /DR << /Font << /F1 5 0 R >> >> /Fields [6 0 R 9 0 R 17 0 R 12 0 R 20 0 R] >> >>",
    `<< /Type /Pages /Count ${gap + 2} /Kids [3 0 R ${blank.map((id) => `${id} 0 R`).join(" ")} 4 0 R] >>`,
    page([10, 18, 12, 20], 13),
    page([11, 19, 7, 8], 14),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    `<< /FT /Btn /Ff 49152 /T (sexo) /V /${sexo ?? "Off"} /Kids [7 0 R 8 0 R] >>`,
    widget(4, "60 600 80 620", mark("M", sexo, 6)),
    widget(4, "100 600 120 620", mark("F", sexo, 6)),
    `<< /FT /Tx /T (nome) /V (${nome}) /DA (/F1 12 Tf 0 g) /Kids [10 0 R 11 0 R] >>`,
    widget(3, "60 700 360 724", "/Parent 9 0 R"),
    widget(4, "60 700 360 724", "/Parent 9 0 R"),
    widget(
      3,
      "60 500 160 524",
      `/FT /Ch /Ff 131072 /T (estado) /DA (/F1 12 Tf 0 g) /DV (PE) /Opt [${STATES.map((state) => `(${state})`).join(" ")}] /V (${estado})`,
    ),
    stream("BT /F1 12 Tf 60 780 Td (Requerimento) Tj ET"),
    stream("BT /F1 12 Tf 60 780 Td (Declaracao) Tj ET"),
    stream("q 0 g 4 4 12 12 re f Q", box),
    stream("", box),
    `<< /FT /Btn /T (aceito) /V /${accepted} /Kids [18 0 R 19 0 R] >>`,
    widget(3, "60 550 80 570", mark("Sim", accepted, 17)),
    widget(4, "60 550 80 570", mark("Sim", accepted, 17)),
    widget(
      3,
      "60 450 160 474",
      "/FT /Btn /Ff 65536 /T (limpar) /MK << /CA (Limpar) /BG [0.8] >> /A << /S /ResetForm >> /DA (/F1 12 Tf 0 g)",
    ),
    ...blank.map(() => page([], 16)),
  ];
  let out = "%PDF-1.7\n";
  const offsets = objects.map((body, index) => {
    const offset = out.length;
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const start = out.length;
  const rows = offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`);
  out += `xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n${rows.join("")}`;
  out += `trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

/** O que o arquivo guarda, relido por outro leitor que não o app; falha se as repetições divergem. */
export async function savedValues(bytes: Buffer): Promise<FormValues> {
  const task = getDocument({ data: new Uint8Array(bytes) });
  const fields = await (await task.promise).getFieldObjects();
  await task.destroy();
  const value = (name: string): string => {
    const all = (fields?.get(name) ?? []) as Array<{ value?: string; page?: number }>;
    const values = new Set(all.filter(({ page }) => page !== -1).map(({ value }) => value ?? ""));
    if (values.size !== 1) throw new Error(`"${name}" diverge: ${[...values].join(" | ")}`);
    return [...values][0] ?? "";
  };
  const sexo = value("sexo");
  return {
    nome: value("nome"),
    aceito: value("aceito") === "Sim",
    sexo: sexo === "M" || sexo === "F" ? sexo : null,
    estado: value("estado"),
  };
}
