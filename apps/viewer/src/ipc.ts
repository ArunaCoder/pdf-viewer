// A fronteira com o Rust: os comandos tipados e a tradução dos erros para português.
//
// Os tipos espelham os DTOs de `src-tauri/src/ipc/dto.rs`, cuja forma do fio é travada lá
// por teste contra o JSON literal. O webview não decide nada sobre o anexo — se é
// executável, que tipo tem, se confere: recebe o veredito do núcleo e o mostra.

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import type { IpcErrorCode } from "./ipc-error-codes.generated";
import type { ScrollModeName, Settings, SettingsChange, SpreadModeName } from "./settings";
import type { SavedTabs } from "./tab-order";

export type { IpcErrorCode };

export interface DocumentInfo {
  id: number;
  name: string;
  /** Em bytes; `null` enquanto o Rust não leu o arquivo, que é quando alguém escolhe a aba. */
  size: number | null;
  path: string | null;
  parentId: number | null;
  /** Como ele foi deixado da última vez, se há o que retomar. */
  view: ReadingView | null;
}

/** O documento que se lê por faixas, em vez de receber inteiro. */
export interface RangedDocument {
  /** Em bytes. */
  size: number;
  /** O máximo que se pede de uma vez. */
  maxRange: number;
}

/** O ponto de leitura e o modo de exibição de um documento. */
export interface ReadingView {
  page: number;
  /** O canto visível da página, em pontos do PDF. */
  left: number;
  top: number;
  /** Um ajuste (`page-width`) ou uma escala (`1.25`). */
  zoom: string;
  rotation: number;
  scrollMode: ScrollModeName;
  spreadMode: SpreadModeName;
  sidebar: boolean;
  /** Se o painel de anexos estava aberto. */
  drawer: boolean;
}

/** Uma página que a pessoa marcou, com o nome que lhe deu. */
export interface Bookmark {
  page: number;
  name: string;
}

export interface DocumentBookmarks {
  /** Na ordem das páginas. */
  bookmarks: Bookmark[];
  /** Se eles ficam guardados; se não, duram o que a aba durar. */
  kept: boolean;
}

export interface IpcErrorPayload {
  code: IpcErrorCode;
  message: string;
}

export interface OpenFailure {
  name: string;
  error: IpcErrorPayload;
}

export interface OpenOutcome {
  opened: DocumentInfo[];
  failed: OpenFailure[];
  /** Outro arquivo do mesmo pedido é o que deve ficar à frente. */
  background: boolean;
}

/** O que a página que acabou de subir precisa mostrar. */
export interface Session {
  /** Os documentos abertos no Rust, na ordem em que foram pedidos. */
  documents: DocumentInfo[];
  failed: OpenFailure[];
  /** Os nomes dos arquivos que ainda estão abrindo. */
  opening: string[];
  settings: Settings;
  /** As abas de antes da recarga ou, na partida, as da última vez. */
  tabs: SavedTabs;
  /** Quantas abas ficaram de uma sessão que não terminou bem, para oferecer. */
  interrupted: number;
  /** Se este app tem como se atualizar. */
  updates: boolean;
}

/** As abas que a pessoa aceitou reabrir. */
export interface Reopened {
  documents: DocumentInfo[];
  active: number | null;
}

/** Como estava a aba que a pessoa fechou: o lugar dela na faixa e o ponto da leitura. */
export interface LeftTab {
  place: number;
  view: ReadingView | null;
}

/** Como está no disco o arquivo de um documento aberto. `version` só serve para comparar uma
 * mudança com outra. */
export type FileOnDisk =
  | { state: "same" }
  | { state: "changed"; version: string }
  | { state: "away" };

/** O que deu o pedido de reabrir a última aba fechada. */
export type ReopenedTab =
  | { state: "opened"; document: DocumentInfo; place: number }
  | ({ state: "failed" } & OpenFailure)
  | { state: "nothing" };

/** As versões que a tela Sobre mostra. */
export interface AboutInfo {
  version: string;
  webview: string | null;
  system: string;
}

export type Origin = { kind: "document" } | { kind: "page"; number: number };

export type AttachmentKind = "pdf" | "image" | "text" | "document" | "other";

/** Por que um tipo de arquivo pede confirmação antes de abrir. */
export type OpenRisk = "web_page" | "archive" | "office" | "windows_feature";

/**
 * O que acontece ao abrir o anexo com o programa padrão. A régua é do Rust, que a aplica de
 * novo quando o pedido chega: aqui ela só decide o que mostrar.
 */
export type OpenVerdict =
  | { verdict: "blocked" }
  | { verdict: "confirm"; risk: OpenRisk }
  | { verdict: "free" };

export interface Attachment {
  id: number;
  name: string;
  /** O nome com que o anexo é gravado, que é o que os vereditos avaliaram. */
  fileName: string;
  description: string | null;
  mimeType: string | null;
  declaredSize: number | null;
  created: string | null;
  modified: string | null;
  hasChecksum: boolean;
  relationship: string | null;
  origin: Origin;
  /** O caminho da pasta do portfólio; vazio na raiz e em PDF comum. */
  folder: string[];
  kind: AttachmentKind;
  /** O MIME com que desenhar a imagem; `null` no que não é imagem. */
  imageType: string | null;
  open: OpenVerdict;
}

export interface Unreadable {
  name: string | null;
  origin: Origin;
  reason: "not_embedded" | "missing_stream";
}

export interface AttachmentListing {
  attachments: Attachment[];
  unreadable: Unreadable[];
  /** Se uma parte da lista não pôde ser lida: vazia, ela não quer dizer "nenhum anexo". */
  incomplete: boolean;
  /** Se o PDF é um portfólio, cujo conteúdo de fato são os arquivos. */
  portfolio: boolean;
  /** Se o documento pede o painel de anexos aberto junto com ele. */
  openPanel: boolean;
  /** O anexo que o portfólio mostra primeiro. */
  initialId: number | null;
}

/** O que a conferência do anexo contra o que o PDF declara concluiu. */
export type Integrity =
  | { status: "checksum_matches" }
  | { status: "size_matches" }
  | { status: "not_declared" }
  | { status: "size_mismatch"; declared: number; actual: number }
  | { status: "checksum_mismatch" }
  | { status: "damaged" };

/** A prévia de leitura de um `.docx` ou `.odt`: blocos com tipo, montados pelo Rust. */
export interface DocumentPreview {
  format: "docx" | "odt";
  headers: DocumentPageRegion[];
  blocks: DocumentBlock[];
  footers: DocumentPageRegion[];
  /** Na ordem das chamadas, que as citam pela posição. */
  footnotes: DocumentFootnote[];
  /** O MIME saiu da assinatura dos bytes, no Rust; `data` é base64. */
  images: Array<{ mimeType: string; data: string }>;
  notes: DocumentNotes;
}

/** Um cabeçalho ou rodapé, com as páginas em que aparece. */
export interface DocumentPageRegion {
  scope: "all" | "first" | "even";
  blocks: DocumentBlock[];
}

/** Sem `label`, o número da nota não é conhecido. */
export interface DocumentFootnote {
  kind: "footnote" | "endnote";
  label: string | null;
  blocks: DocumentBlock[];
}

export type DocumentBlock =
  | {
      type: "paragraph";
      role: DocumentRole;
      marker: DocumentMarker | null;
      align: "start" | "center" | "end" | "justify";
      inlines: DocumentInline[];
    }
  | { type: "table"; rows: Array<{ cells: DocumentCell[] }> }
  | { type: "text_box"; blocks: DocumentBlock[] };

/** `unknown` é o número que o Rust não conseguiu calcular com certeza. */
export type DocumentMarker =
  | { kind: "label"; text: string; gap: "tab" | "space" | "none" }
  | { kind: "unknown" };

export type DocumentRole =
  | { kind: "body" }
  | { kind: "heading"; level: number }
  | { kind: "list_item"; level: number };

export type DocumentMark =
  | "bold"
  | "italic"
  | "underline"
  | "strike"
  | "superscript"
  | "subscript"
  | "caps"
  | "inserted"
  | "deleted";

/** O que a prévia pode deixar de fora. */
export type DocumentOmission =
  | "number"
  | "image"
  | "drawing"
  | "object"
  | "equation"
  | "symbol"
  | "field"
  | "import"
  | "note_text"
  | "page_region"
  | "comment"
  | "hidden_text"
  | "styles";

export type DocumentInline =
  | { type: "text"; text: string; marks: DocumentMark[] }
  | { type: "break" }
  | { type: "image"; index: number }
  | { type: "note"; index: number }
  | { type: "page_number" }
  | { type: "page_count" }
  /** Aonde leva o link que acabou aqui, quando o texto dele não diz. */
  | { type: "link_target"; address: string }
  | { type: "omitted"; kind: DocumentOmission };

export interface DocumentCell {
  colSpan: number;
  rowSpan: number;
  blocks: DocumentBlock[];
}

export interface DocumentNotes {
  hasMacros: boolean;
  trackedChanges: boolean;
  omitted: Array<{ kind: DocumentOmission; count: number }>;
  truncated: boolean;
}

export interface RecentEntry {
  id: number;
  name: string;
  folder: string;
}

/** `missing`: a pasta responde e o arquivo não está nela. `unreachable`: a unidade ou a rede
 * está fora do ar, e o arquivo pode voltar com ela. */
export type RecentState = "available" | "missing" | "unreachable";

export interface SavedFile {
  path: string;
  /** Com que `showSaved` o mostra na pasta, aqui e nos outros que se gravam. */
  place: number;
  /** Se é o arquivo de onde o documento veio, por mais que o caminho se escreva diferente. */
  original: boolean;
}

/** Um PDF que a pessoa escolheu para juntar a outros. */
export interface ChosenFile {
  id: number;
  name: string;
  size: number;
}

/** De onde saíram páginas de um arquivo novo. */
export type PageOrigin = { kind: "document" | "file"; id: number };

/** O arquivo novo, já gravado. */
export interface NewFile {
  path: string;
  place: number;
  /** Com que `openNewFile` o abre. */
  id: number;
}

/** O texto de um documento, já gravado. */
export interface SavedText {
  path: string;
  place: number;
}

/** A relação dos anexos, já gravada. */
export interface SavedReport {
  path: string;
  place: number;
  /** Quantos anexos estão nela. */
  listed: number;
  /** Os nomes do que ficou sem SHA-256. */
  unread: string[];
  /** Se o PDF pode ter anexos que não estão nela. */
  incomplete: boolean;
}

/** Quanto da relação dos anexos de um documento já foi feito. */
export interface ReportProgress {
  documentId: number;
  done: number;
  total: number;
}

export interface SavedAttachment {
  path: string;
  place: number;
  /** Se o arquivo leva a marca de "veio da internet", que faz o Windows avisar ao abri-lo. */
  marked: boolean;
  integrity: Integrity;
}

export interface SavedBatch {
  folder: string;
  /** O do primeiro que se gravou nela; `null` se nenhum foi. */
  place: number | null;
  saved: number;
  /** Os que ficaram de fora por poderem executar código. */
  skipped: number;
  /** Os salvos que estão danificados ou não são o que o PDF declara. */
  suspect: string[];
  /** Quantos dos que pedem cuidado ficaram sem a marca de "veio da internet". */
  unmarked: number;
  failed: OpenFailure[];
}

/** As assinaturas digitais do documento, da mais antiga para a mais nova. */
export interface SignatureListing {
  signatures: Signature[];
  /** Se pode haver outras, que não se conseguiu ler. */
  incomplete: boolean;
}

/**
 * Uma assinatura digital do documento. Nome, data, motivo e local são o que o arquivo
 * **declara**; `coverage` é o que o Rust conferiu: que parte do arquivo ela abrange.
 */
export interface Signature {
  kind: "signature" | "timestamp";
  signer: string | null;
  signedAt: string | null;
  reason: string | null;
  location: string | null;
  coverage: "whole_document" | "before_later_signature" | "changed_after" | "incomplete";
}

/** As assinaturas conferidas pelo Rust, lidas do mesmo arquivo que ele conferiu. */
export interface VerifiedListing {
  signatures: VerifiedSignature[];
  incomplete: boolean;
}

export interface VerifiedSignature extends Signature {
  check: SignatureCheck;
}

/** O que o Rust apurou de uma assinatura. O webview só o mostra. */
export interface SignatureCheck {
  /** O resumo das três respostas abaixo: a do problema mais grave. */
  verdict:
    | "valid"
    | "later_additions"
    | "changed_after"
    | "unconfirmed_signer"
    | "out_of_date"
    | "refused_signer"
    | "altered"
    | "mismatched"
    | "unchecked";
  /** O peso do veredito. */
  level: "good" | "caution" | "bad" | "unknown";
  /** Se o conteúdo é o que foi assinado. */
  content: "intact" | "altered" | "mismatched" | "unchecked";
  /** Por que o conteúdo não se conferiu, quando não se conferiu. */
  reason:
    | "other_format"
    | "unsound_range"
    | "malformed"
    | "no_certificate"
    | "weak_algorithm"
    | "unsupported_algorithm"
    | "timed_out"
    | "unavailable"
    | null;
  /** O que há no arquivo além do que ela abrange. */
  changes: "none" | "covered_by_later" | "covered_by_unchecked" | "uncovered" | "inside";
  /** `null` quando não se provou que a assinatura foi feita com ele. */
  certificate: SignerCertificate | null;
}

/** O certificado de quem assinou. O nome só está confirmado com `trust` em `trusted` ou `recognized`. */
export interface SignerCertificate {
  subject: string | null;
  issuer: string | null;
  notBefore: string;
  notAfter: string;
  /** Onde o dia de hoje cai no prazo. */
  period: "current" | "expired" | "not_yet_valid";
  /** Onde a data que o arquivo declara cai no prazo; `null` se ele não declara uma. */
  declaredDate: "in_period" | "out_of_period" | "in_future" | null;
  /** Quem conhece o emissor: o Windows (`trusted`), ou só o app (`recognized`), pelas raízes dele. */
  trust:
    | "trusted"
    | "recognized"
    | "unknown_issuer"
    | "self_signed"
    | "not_for_signing"
    | "weak_algorithm"
    | "blocked"
    | "rejected"
    | "unchecked";
  /** A cadeia brasileira de que ele faz parte, se está confirmado e é de uma delas. */
  authority: "icp_brasil" | "gov_br" | null;
}

/** A falha de um comando, com o código que decide o que mostrar. */
export class IpcFailure extends Error {
  constructor(
    readonly code: IpcErrorCode,
    readonly detail: string,
  ) {
    super(errorMessage(code));
    this.name = "IpcFailure";
  }
}

function isErrorPayload(value: unknown): value is IpcErrorPayload {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { code?: unknown }).code === "string" &&
    typeof (value as { message?: unknown }).message === "string"
  );
}

/** A falha do Rust como `IpcFailure`; o que não vier na forma do contrato é interno. */
export function toFailure(error: unknown): IpcFailure {
  if (error instanceof IpcFailure) return error;
  if (isErrorPayload(error)) return new IpcFailure(error.code, error.message);
  return new IpcFailure("internal", String(error));
}

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (error) {
    throw toFailure(error);
  }
}

/** Uma chamada cujo corpo são os bytes de um PDF; o que se diz sobre ele vai nos cabeçalhos. */
async function sendPdf<T>(
  command: string,
  bytes: Uint8Array,
  headers: Record<string, string>,
): Promise<T> {
  try {
    return await invoke<T>(command, bytes, { headers });
  } catch (error) {
    throw toFailure(error);
  }
}

/** Manda os bytes de um documento aberto. */
const sendDocument = <T>(command: string, documentId: number, bytes: Uint8Array): Promise<T> =>
  sendPdf(command, bytes, { "document-id": String(documentId) });

/** O texto em português para o código. */
export function errorMessage(code: IpcErrorCode): string {
  switch (code) {
    case "unknown_document":
      return "Este documento não está mais aberto.";
    case "unknown_attachment":
      return "Este anexo não existe mais no documento.";
    case "file_not_found":
      return "O arquivo não está mais nesta pasta. Ele pode ter sido movido, renomeado ou apagado.";
    case "location_unavailable":
      return "A unidade ou a rede onde o arquivo está não responde. Conecte o pendrive, a rede ou a VPN e tente de novo.";
    case "access_denied":
      return "O Windows não deu permissão para usar este arquivo ou pasta. Escolha outra pasta ou peça acesso a quem administra o computador.";
    case "file_in_use":
      return "O arquivo está em uso por outro programa. Feche-o lá e tente de novo.";
    case "disk_full":
      return "Não há espaço livre no disco. Libere espaço ou escolha outro lugar para salvar.";
    case "read_only_location":
      return "Este disco ou pasta não aceita gravação. Escolha outro lugar para salvar.";
    case "is_a_folder":
      return "Isto é uma pasta. Abra ou arraste os arquivos PDF que estão dentro dela.";
    case "io":
      return "Não foi possível ler ou gravar o arquivo. Tente de novo; se continuar, copie-o para outra pasta e use a cópia.";
    case "not_a_pdf":
      return "O arquivo não é um PDF, apesar do nome. Confira se o download terminou ou peça o arquivo de novo.";
    case "document_too_large":
      return "O PDF tem mais de 1 GB, que é o limite do Violeta.";
    case "too_much_open":
      return "Os PDFs abertos já ocupam quase todos os 2 GB que o Violeta usa. Feche algum e tente de novo.";
    case "password_required":
      return "O PDF é protegido por senha.";
    case "wrong_password":
      return "A senha está incorreta.";
    case "unsupported_encryption":
      return "Este PDF usa um tipo de proteção que o Violeta ainda não lê.";
    case "malformed_pdf":
      return "A estrutura do PDF está danificada; os anexos não puderam ser lidos.";
    case "attachment_too_large":
      return "O anexo é grande demais para esta operação.";
    case "search_budget_spent":
      return "A busca já leu tudo o que uma só pode ler.";
    case "attachment_undecodable":
      return "O conteúdo do anexo está danificado ou usa uma compressão que o Violeta não lê.";
    case "unsupported_document":
      return "O conteúdo do anexo não é um documento .docx ou .odt, apesar do nome.";
    case "protected_document":
      return "O documento é protegido por senha ou está num formato antigo (.doc); não há pré-visualização.";
    case "malformed_document":
      return "A estrutura do documento está danificada; não foi possível pré-visualizá-lo.";
    case "blocked_executable":
      return "Este tipo de arquivo pode executar código ou trazer programas, e o Violeta não o abre. Salve-o e verifique-o com o antivírus antes de usar.";
    case "confirmation_required":
      return "Este tipo de arquivo só é aberto depois da sua confirmação.";
    case "download_mark_failed":
      return "O arquivo não pôde ser marcado como vindo da internet, e sem isso o Windows não avisaria dos riscos. Salve-o e verifique-o antes de abrir.";
    case "unsupported_link":
      return "Por segurança, o Violeta não abre este tipo de link.";
    case "not_on_disk":
      return "Este documento veio de um anexo e não está em nenhuma pasta. Salve uma cópia primeiro.";
    case "file_changed":
      return "O arquivo foi alterado por outro programa depois de aberto aqui.";
    case "original_set_aside":
      return "A gravação parou no meio, e o arquivo original ficou na mesma pasta com outro nome, que começa com “.violeta-”. Suas alterações continuam aqui: salve uma cópia.";
    case "read_only_file":
      return "O arquivo é somente leitura.";
    case "edit_mismatch":
      return "As alterações não correspondem ao documento que foi aberto; nada foi gravado.";
    case "unsupported_image":
      return "Este arquivo não é uma imagem que dá para pôr na página. Use PNG, JPEG, WebP, GIF ou BMP.";
    case "image_too_large":
      return "A imagem é grande demais. Use uma de até 25 MB e 64 megapixels.";
    case "overwrites_source":
      return "O arquivo novo não pode tomar o lugar de um PDF que está em uso aqui. Escolha outro nome ou outra pasta.";
    case "unknown_place":
      return "O Violeta não lembra mais onde este arquivo foi salvo. Procure-o pelo Explorador de Arquivos.";
    case "unknown_recent":
      return "Este item não está mais na lista de recentes.";
    case "update_check_failed":
      return "Não foi possível procurar a atualização. Confira a conexão com a internet e tente de novo.";
    case "update_download_failed":
      return "A atualização não chegou inteira ou não passou na conferência, e nada mudou no Violeta. Confira a conexão e tente de novo.";
    case "update_install_failed":
      return "A atualização não pôde ser instalada, e o Violeta continua como estava. Tente de novo mais tarde.";
    case "internal":
      return "Algo falhou no Violeta. Tente de novo; se continuar, feche-o e abra de novo.";
    default:
      return unhandled(code);
  }
}

function unhandled(code: never): string {
  return `Erro inesperado (${String(code)}).`;
}

// ── Comandos ────────────────────────────────────────────────────────────────

/** Mostra o seletor; cada arquivo escolhido chega por `onDocumentsOpened`. */
export const pickDocuments = (): Promise<void> => call("pick_documents");

export const startSession = (): Promise<Session> => call("start_session");

export const updateSettings = (changes: SettingsChange): Promise<void> =>
  call("update_settings", { changes });

/** Abre a tela do Windows em que se escolhe o leitor padrão de PDF. */
export const openDefaultApps = (): Promise<void> => call("open_default_apps");

export const about = (): Promise<AboutInfo> => call("about");

/** O fim do log, já sem nomes nem caminhos de arquivo. */
export const recentLog = (): Promise<string> => call("recent_log");

export const showLogFolder = (): Promise<void> => call("show_log_folder");

export const recentDocuments = (): Promise<RecentEntry[]> => call("recent_documents");

export const recentState = (recentId: number): Promise<RecentState> =>
  call("recent_state", { recentId });

export const openRecent = (recentId: number): Promise<DocumentInfo> =>
  call("open_recent", { recentId });

export const removeRecent = (recentId: number): Promise<void> =>
  call("remove_recent", { recentId });

export const clearRecent = (): Promise<void> => call("clear_recent");

/** Os bytes do documento; o que é grande demais para vir inteiro se pede com `documentRange`. */
export const documentBytes = (documentId: number): Promise<ArrayBuffer | RangedDocument> =>
  call("document_bytes", { documentId });

/** Os bytes do documento de `begin` até antes de `end`, no máximo `maxRange` deles. */
export const documentRange = (
  documentId: number,
  begin: number,
  end: number,
): Promise<ArrayBuffer> => call("document_range", { documentId, begin, end });

/** O documento apareceu, ou a tela disse por que não: ele não travou o app. */
export const documentShown = (documentId: number): Promise<void> =>
  call("document_shown", { documentId });

export const rememberView = (documentId: number, view: ReadingView): Promise<void> =>
  call("remember_view", { documentId, view });

export const setTabs = (tabs: SavedTabs): Promise<void> => call("set_tabs", { tabs });

/** Reabre as abas de uma sessão que não terminou bem, ou as esquece. */
export const restoreTabs = (accepted: boolean): Promise<Reopened> =>
  call("restore_tabs", { accepted });

/** Fecha o documento. `seen` é quantas vezes ele já foi recebido: com outra a caminho, ele fica.
 * `tab` é a aba que a pessoa fechou, e que pode querer de volta. */
export const closeDocument = (
  documentId: number,
  seen: number,
  tab: LeftTab | null,
): Promise<void> => call("close_document", { documentId, seen, tab });

export const reopenClosedTab = (): Promise<ReopenedTab> => call("reopen_closed_tab");

/** Se outro programa mudou o arquivo do documento; `known` é a mudança que já se conhece. */
export const fileOnDisk = (documentId: number, known: string | null): Promise<FileOnDisk> =>
  call("file_on_disk", { documentId, known });

/** O arquivo do documento como ele está agora, em outro documento; `null` se não mudou. */
export const reloadDocument = (documentId: number): Promise<DocumentInfo | null> =>
  call("reload_document", { documentId });

/** A imagem que a pessoa escolheu no seletor, já conferida; `null` se ela desistiu. */
export async function pickImage(): Promise<ArrayBuffer | null> {
  const bytes = await call<ArrayBuffer>("pick_image");
  return bytes.byteLength > 0 ? bytes : null;
}

/** Os marcadores que a pessoa pôs no documento. */
export const listBookmarks = (documentId: number): Promise<DocumentBookmarks> =>
  call("list_bookmarks", { documentId });

/** Troca os marcadores do documento; `false` se eles só duram o que a aba durar. */
export const setBookmarks = (
  documentId: number,
  bookmarks: readonly Bookmark[],
): Promise<boolean> => call("set_bookmarks", { documentId, bookmarks });

/** Quantos marcadores se perdem com o recente `recentId` ou, sem ele, com o histórico inteiro. */
export const countBookmarks = (recentId: number | null): Promise<number> =>
  call("count_bookmarks", { recentId });

export const saveDocumentCopy = (documentId: number): Promise<SavedFile | null> =>
  call("save_document_copy", { documentId });

/** Grava o documento alterado no arquivo de onde ele veio. */
export const saveDocument = (documentId: number, bytes: Uint8Array): Promise<SavedFile> =>
  sendDocument("save_document", documentId, bytes);

/** Grava o documento alterado onde a pessoa escolher; `null` se ela desistir. */
export const saveEditedCopy = (documentId: number, bytes: Uint8Array): Promise<SavedFile | null> =>
  sendDocument("save_edited_copy", documentId, bytes);

/** Grava o texto do documento onde a pessoa escolher, e devolve onde; `null` se ela desistir. */
export const exportText = (documentId: number, bytes: Uint8Array): Promise<SavedText | null> =>
  sendDocument("export_text", documentId, bytes);

export const setUnsaved = (documentId: number, unsaved: boolean): Promise<void> =>
  call("set_unsaved", { documentId, unsaved });

export const listSignatures = (
  documentId: number,
  password: string | null,
): Promise<SignatureListing> => call("list_signatures", { documentId, password });

export const verifySignatures = (
  documentId: number,
  password: string | null,
): Promise<VerifiedListing> => call("verify_signatures", { documentId, password });

export const acknowledgeClose = (): Promise<void> => call("acknowledge_close");

/** O que veio do pedido de fechar a janela. */
export type CloseOutcome =
  | { state: "closed" }
  /** Uma gravação terminou enquanto se esperava: dá para pedir de novo. */
  | { state: "retry" }
  /** Uma gravação terminou mal, e a janela fica para a pessoa ler o aviso dela. */
  | { state: "failed" }
  | { state: "writing"; names: string[] };

/** Fecha a janela; o que estiver sendo gravado só é interrompido com `interrupt`. */
export const closeWindow = (interrupt: boolean): Promise<CloseOutcome> =>
  call("close_window", { interrupt });

/** Uma versão mais nova do app, com o que mudou nela, uma linha por item. */
export interface UpdateInfo {
  version: string;
  notes: string[];
}

/** Procura uma versão nova; `automatic` é a procura que ninguém pediu. */
export const checkUpdate = (automatic: boolean): Promise<UpdateInfo | null> =>
  call("check_update", { automatic });

/** O que é das abas abertas quando o app fecha para se atualizar. */
export interface TabsAfterUpdate {
  /** Quantas voltam. */
  returning: number;
  /** Os nomes dos documentos que não voltam. */
  lost: string[];
}

export const tabsAfterUpdate = (): Promise<TabsAfterUpdate> => call("tabs_after_update");

/** Baixa e confere a versão encontrada. */
export const downloadUpdate = (): Promise<void> => call("download_update");

/** Fecha o app para instalar a versão baixada, nas condições de `closeWindow`. */
export const installUpdate = (interrupt: boolean): Promise<CloseOutcome> =>
  call("install_update", { interrupt });

export const showInFolder = (documentId: number): Promise<void> =>
  call("show_in_folder", { documentId });

/** Mostra no Explorador o que se gravou no lugar `place`. */
export const showSaved = (place: number): Promise<void> => call("show_saved", { place });

/** Pergunta à pessoa e abre `url`; `label` é o que o link diz na página. */
export const openExternalLink = (url: string, label: string): Promise<void> =>
  call("open_external_link", { url, label });

export const listAttachments = (
  documentId: number,
  password: string | null,
): Promise<AttachmentListing> => call("list_attachments", { documentId, password });

export const attachmentBytes = (documentId: number, attachmentId: number): Promise<ArrayBuffer> =>
  call("attachment_bytes", { documentId, attachmentId });

export const attachmentDocumentPreview = (
  documentId: number,
  attachmentId: number,
): Promise<DocumentPreview> => call("attachment_document_preview", { documentId, attachmentId });

/**
 * Os bytes de um anexo PDF ou de texto, inteiros, para a busca de número `search`: o Rust soma
 * o que cada uma extrai, e um número novo é uma busca nova.
 */
export const searchableBytes = (
  documentId: number,
  attachmentId: number,
  search: number,
): Promise<ArrayBuffer> => call("searchable_bytes", { documentId, attachmentId, search });

/** O texto de um anexo `.docx` ou `.odt`, nos blocos da prévia e sem as imagens. */
export const searchableDocument = (
  documentId: number,
  attachmentId: number,
  search: number,
): Promise<DocumentPreview> => call("searchable_document", { documentId, attachmentId, search });

export const verifyAttachment = (documentId: number, attachmentId: number): Promise<Integrity> =>
  call("verify_attachment", { documentId, attachmentId });

export const openAttachmentAsDocument = (
  documentId: number,
  attachmentId: number,
): Promise<DocumentInfo> => call("open_attachment_as_document", { documentId, attachmentId });

export const saveAttachment = (
  documentId: number,
  attachmentId: number,
): Promise<SavedAttachment | null> => call("save_attachment", { documentId, attachmentId });

/**
 * Salva numa pasta os anexos de `attachmentIds`, ou todos, com `null`. Sem `includeBlocked`,
 * ficam de fora os que executam código.
 */
export const saveAttachments = (
  documentId: number,
  attachmentIds: number[] | null,
  includeBlocked: boolean,
): Promise<SavedBatch | null> =>
  call("save_attachments", { documentId, attachmentIds, includeBlocked });

/**
 * Grava onde a pessoa escolher a relação dos anexos de `attachmentIds`, ou de todos, com `null`.
 * Devolve `null` se ela desistir, no seletor ou com `stopAttachmentReport`.
 */
export const saveAttachmentReport = (
  documentId: number,
  attachmentIds: number[] | null,
): Promise<SavedReport | null> => call("save_attachment_report", { documentId, attachmentIds });

/** Para a relação em andamento do documento, sem gravar nada. */
export const stopAttachmentReport = (documentId: number): Promise<void> =>
  call("stop_attachment_report", { documentId });

/** Abre no programa padrão; o tipo que pede confirmação é recusado sem `confirmed`. */
export const openAttachmentExternally = (
  documentId: number,
  attachmentId: number,
  confirmed: boolean,
): Promise<Integrity> =>
  call("open_attachment_externally", { documentId, attachmentId, confirmed });

/** O seletor dos PDFs que a pessoa quer juntar; vazio se ela desistir. Não os abre em aba. */
export const pickFilesToJoin = (): Promise<ChosenFile[]> => call("pick_files_to_join");

/** Os bytes de um PDF escolhido, os mesmos a cada leitura. */
export const chosenFileBytes = (fileId: number): Promise<ArrayBuffer> =>
  call("chosen_file_bytes", { fileId });

/**
 * Grava um PDF montado aqui onde a pessoa escolher; `null` se ela desistir. As origens dizem ao
 * Rust o que ele não pode sobrescrever e se o arquivo novo leva a marca de baixado; `pages`, o
 * trecho extraído, entra no nome sugerido quando se escreve em ASCII, que é o que um cabeçalho
 * leva.
 */
export const saveNewFile = (
  bytes: Uint8Array,
  origins: readonly PageOrigin[],
  pages = "",
): Promise<NewFile | null> =>
  sendPdf("save_new_file", bytes, {
    origins: origins.map(({ kind, id }) => `${kind}:${id}`).join(","),
    ...(/^[ -~]+$/.test(pages) ? { pages } : {}),
  });

/** Abre numa aba o arquivo que `saveNewFile` gravou. */
export const openNewFile = (fileId: number): Promise<void> => call("open_new_file", { fileId });

/** Os documentos que o Rust abriu por fora do webview (seletor, arrastar, segunda instância). */
export const onDocumentsOpened = (handler: (outcome: OpenOutcome) => void): Promise<UnlistenFn> =>
  listen<OpenOutcome>("documents-opened", (event) => handler(event.payload));

/** Os nomes dos arquivos que estão abrindo agora, a cada mudança; vazio quando não há nenhum. */
export const onDocumentsOpening = (handler: (names: string[]) => void): Promise<UnlistenFn> =>
  listen<string[]>("documents-opening", (event) => handler(event.payload));

/** Quanto da relação dos anexos já foi feito, desde que a pessoa escolheu onde gravá-la. */
export const onReportProgress = (
  handler: (progress: ReportProgress) => void,
): Promise<UnlistenFn> =>
  listen<ReportProgress>("attachment-report-progress", (event) => handler(event.payload));

/** O Rust mudou uma preferência por conta própria. */
export const onSettingsChanged = (handler: (settings: Settings) => void): Promise<UnlistenFn> =>
  listen<Settings>("settings-changed", (event) => handler(event.payload));

/** A janela foi mandada fechar com alterações por salvar (`src-tauri/src/closing.rs`). */
export const onCloseRequested = (handler: () => void): Promise<UnlistenFn> =>
  listen("close-requested", () => handler());
