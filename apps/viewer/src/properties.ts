// O diálogo de Propriedades. Quase tudo nele é o que o arquivo diz de si, e o texto separa isso
// do que o app conferiu: "diz ser PDF/A" não é "é PDF/A".

import { withLocalZone } from "./annotation-data";
import { propertyList } from "./dialogs";
import {
  declaredStandards,
  type Fact,
  languageName,
  permissionFacts,
  restricts,
} from "./document-facts";
import { el } from "./dom";
import { formatBytes, formatDate } from "./format";
import { type PDFDocumentProxy, pdfjsLib } from "./pdfjs";
import { noticeText, type SignatureReading } from "./signatures";
import { button, modal } from "./ui";

export interface PropertiesSource {
  pdf: PDFDocumentProxy;
  name: string;
  /** O caminho em disco; `null` no documento que veio de um anexo. */
  path: string | null;
  size: number;
  /** Se o documento só abriu depois de uma senha. */
  password: boolean;
  signatures: Promise<SignatureReading>;
}

interface InfoDictionary {
  Title?: unknown;
  Author?: unknown;
  Subject?: unknown;
  Keywords?: unknown;
  Creator?: unknown;
  Producer?: unknown;
  CreationDate?: unknown;
  ModDate?: unknown;
  Language?: unknown;
  PDFFormatVersion?: unknown;
  IsLinearized?: unknown;
  IsAcroFormPresent?: unknown;
  EncryptFilterName?: unknown;
  /** O que o dicionário tem além do que a norma prevê. */
  Custom?: ReadonlyMap<string, unknown>;
}

/** As propriedades do documento: o que o PDF diz de si, a segurança dele e o arquivo. */
export async function showProperties(source: PropertiesSource): Promise<void> {
  const { body, footer, close } = modal({
    title: "Propriedades",
    subtitle: source.name,
    icon: "info",
    size: "md",
  });
  body.append(el("p", { class: "modal-text", text: "Lendo as propriedades…" }));
  footer.append(button({ label: "Fechar", variant: "primary", onClick: close }));

  const file = section("Arquivo", [
    ["Tamanho do arquivo", formatBytes(source.size)],
    ["Local", source.path ?? "Aberto a partir de um anexo"],
  ]);
  try {
    body.replaceChildren(...(await documentSections(source)), file);
  } catch {
    // O PDF com defeito não diz nada de si; o que se sabe do arquivo continua valendo.
    body.replaceChildren(
      el("p", {
        class: "modal-text",
        text: "Não foi possível ler as propriedades deste PDF: a estrutura dele está danificada.",
        attrs: { role: "alert" },
      }),
      file,
    );
  }
}

async function documentSections(source: PropertiesSource): Promise<HTMLElement[]> {
  const { pdf } = source;
  const [{ info, metadata }, firstPage, permissions, marks, signatures] = await Promise.all([
    pdf.getMetadata(),
    pdf.getPage(1),
    pdf.getPermissions(),
    pdf.getMarkInfo(),
    source.signatures,
  ]);
  const dictionary = info as InfoDictionary;
  const xmp: unknown = metadata?.getRaw();
  const { width, height } = firstPage.getViewport({ scale: 1 });
  return [
    section("Documento", [
      ["Título", text(dictionary.Title)],
      ["Autor", text(dictionary.Author)],
      ["Assunto", text(dictionary.Subject)],
      ["Palavras-chave", text(dictionary.Keywords)],
      ["Criado em", pdfDate(dictionary.CreationDate)],
      ["Modificado em", pdfDate(dictionary.ModDate)],
      ["Aplicativo", text(dictionary.Creator)],
      ["Produtor do PDF", text(dictionary.Producer)],
      ["Versão do PDF", text(dictionary.PDFFormatVersion)],
      ["Idioma", languageName(dictionary.Language)],
      ["Páginas", String(pdf.numPages)],
      ["Tamanho da página", `${millimetres(width)} × ${millimetres(height)} mm`],
      ["Formulário", yesNo(dictionary.IsAcroFormPresent)],
      ["Otimizado para web", yesNo(dictionary.IsLinearized)],
    ]),
    securitySection(source.password, dictionary, permissions, signatures),
    standardsSection(
      typeof xmp === "string" ? xmp : null,
      dictionary.Custom?.get("GTS_PDFXVersion"),
      (marks as ReadonlyMap<string, boolean> | null)?.get("Marked") === true,
    ),
  ];
}

function securitySection(
  password: boolean,
  dictionary: InfoDictionary,
  permissions: ReadonlySet<number> | null,
  signatures: SignatureReading,
): HTMLElement {
  const flags = pdfjsLib.PermissionFlag;
  const facts: Fact[] = [
    ["Pede senha para abrir", yesNo(password)],
    ["Assinaturas digitais", noticeText(signatures) ?? "Nenhuma"],
  ];
  if (permissions === null || !restricts(permissions, flags)) {
    // A cifra que não diz as permissões de um jeito legível não vira "nenhuma restrição".
    const unknown = permissions === null && text(dictionary.EncryptFilterName) !== null;
    facts.push(["Restrições do autor", unknown ? "Não foi possível ler" : "Nenhuma"]);
    return section("Segurança", facts);
  }
  const copies = permissions.has(flags.COPY) ? "" : " Aqui, copiar o texto continua possível.";
  return section("Segurança", [...facts, ...permissionFacts(permissions, flags)], {
    note: `As permissões são um pedido de quem fez o arquivo, e cada programa decide se o segue.${copies}`,
  });
}

function standardsSection(xmp: string | null, press: unknown, marked: boolean): HTMLElement {
  const standards = declaredStandards(xmp, press);
  const unread = standards === "unreadable";
  const { archive, accessible, press: pressName } = unread ? NO_STANDARDS : standards;
  const says = (name: string | null): string =>
    name === null ? (unread ? "Não foi possível ler" : "Não declara") : `Diz ser ${name}`;
  const facts: Fact[] = [
    ["Arquivamento (PDF/A)", says(archive)],
    ["Acessibilidade (PDF/UA)", says(accessible)],
    ["Marcações para leitor de tela", marked ? "Diz ter" : "Não declara"],
  ];
  if (pressName !== null) facts.push(["Impressão gráfica (PDF/X)", says(pressName)]);
  const declares = marked || [archive, accessible, pressName].some((name) => name !== null);
  return section("Padrões", facts, {
    note: declares
      ? "É o que o arquivo diz de si: o visualizador não confere se ele cumpre o padrão."
      : null,
  });
}

const NO_STANDARDS = { archive: null, accessible: null, press: null };

function section(
  title: string,
  facts: readonly Fact[],
  { note = null }: { note?: string | null } = {},
): HTMLElement {
  return el("section", { class: "property-section", attrs: { "aria-label": title } }, [
    el("h3", { text: title }),
    propertyList(facts),
    note === null ? null : el("p", { class: "property-note", text: note }),
  ]);
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function pdfDate(value: unknown): string | null {
  return typeof value === "string"
    ? formatDate(pdfjsLib.PDFDateString.toDateObject(withLocalZone(value)))
    : null;
}

function yesNo(value: unknown): string {
  return value === true ? "Sim" : "Não";
}

/** 72 pontos por polegada, 25,4 mm por polegada. */
function millimetres(points: number): string {
  return String(Math.round((points / 72) * 25.4));
}
