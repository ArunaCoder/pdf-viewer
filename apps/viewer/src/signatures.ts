// As assinaturas digitais do documento: a faixa discreta no topo e a lista. O app mostra o
// que o arquivo declara e que parte dele cada assinatura abrange, as duas coisas lidas pelo
// Rust; se a assinatura vale, ninguém aqui conferiu, e o texto diz isso sempre.

import { el } from "./dom";
import { countLabel, formatIsoDate } from "./format";
import { type IconName, icon } from "./icons";
import type { Signature, SignatureListing } from "./ipc";
import { button, modal } from "./ui";

/** O que se sabe das assinaturas: a lista, ou que não deu para lê-las. */
export type SignatureReading = SignatureListing | "unreadable";

const NOT_CHECKED = "A validade não foi conferida.";

const MAY_HAVE_MORE =
  "Parte do arquivo está danificada, e pode haver outras assinaturas que não foi possível ler.";

/** O texto da faixa; `null` quando não há o que avisar. */
export function noticeText(reading: SignatureReading): string | null {
  if (reading === "unreadable")
    return "Este documento parece ter assinatura digital, mas não foi possível lê-la.";
  const { signatures: found, incomplete } = reading;
  if (found.length === 0) return null;
  const signatures = found.filter(({ kind }) => kind === "signature").length;
  const stamps = found.length - signatures;
  const parts = [
    signatures > 0 ? countLabel(signatures, "assinatura digital", "assinaturas digitais") : null,
    stamps > 0 ? countLabel(stamps, "carimbo de tempo", "carimbos de tempo") : null,
  ].filter((part) => part !== null);
  const changed = wasChangedAfterSigning(found) ? " e foi alterado depois" : "";
  const known = `Este documento tem ${parts.join(" e ")}${changed}. ${NOT_CHECKED}`;
  return incomplete ? `${known} ${MAY_HAVE_MORE}` : known;
}

/** Se o arquivo recebeu, depois da última assinatura, algo que nenhuma abrange. */
export function wasChangedAfterSigning(signatures: readonly Signature[]): boolean {
  return signatures.some(({ coverage }) => coverage === "changed_after");
}

interface CoverageLabel {
  icon: IconName;
  text: string;
  attention: boolean;
}

const COVERAGE: Record<Signature["coverage"], CoverageLabel> = {
  whole_document: {
    icon: "file-text",
    text: "Abrange o documento inteiro, como ele está agora.",
    attention: false,
  },
  before_later_signature: {
    icon: "layers",
    text: "Depois, o documento recebeu acréscimos, abrangidos por uma assinatura seguinte.",
    attention: false,
  },
  changed_after: {
    icon: "alert",
    text: "O documento foi alterado depois.",
    attention: true,
  },
  incomplete: {
    icon: "alert",
    text: "Não abrange o documento inteiro: há conteúdo fora do que foi assinado.",
    attention: true,
  },
};

/** O nome a mostrar: o declarado, ou o que dá para dizer sem ele. */
export function signerLabel(signature: Signature): string {
  if (signature.signer !== null) return signature.signer;
  return signature.kind === "timestamp" ? "Carimbo de tempo" : "Assinante não informado no arquivo";
}

/** A faixa no topo do documento assinado. Nasce escondida e aparece quando há o que dizer. */
export class SignatureNotice {
  readonly root: HTMLElement;
  private readonly text = el("p", { class: "notice-text", attrs: { role: "status" } });
  private readonly details: HTMLButtonElement;
  private dismissed = false;

  constructor(open: () => void) {
    this.details = button({
      label: "Ver assinaturas",
      variant: "soft",
      size: "sm",
      onClick: open,
    });
    this.root = el(
      "section",
      { class: "notice", attrs: { "aria-label": "Assinaturas do documento" } },
      [
        el("span", { class: "notice-icon" }, [icon("signature", 18)]),
        this.text,
        this.details,
        button({
          icon: "x",
          title: "Ocultar aviso",
          size: "sm",
          onClick: () => {
            this.dismissed = true;
            this.root.hidden = true;
          },
        }),
      ],
    );
    this.root.hidden = true;
  }

  show(reading: SignatureReading): void {
    const text = noticeText(reading);
    this.root.hidden = text === null || this.dismissed;
    this.details.hidden = reading === "unreadable";
    this.text.textContent = text ?? "";
  }
}

/** O diálogo com a lista das assinaturas. */
export function showSignatures(name: string, { signatures, incomplete }: SignatureListing): void {
  const { body, footer, close } = modal({
    title: "Assinaturas do documento",
    subtitle: name,
    icon: "signature",
    size: "md",
  });
  footer.append(button({ label: "Fechar", variant: "primary", onClick: close }));
  body.append(
    el("p", {
      class: "modal-text",
      text: `${NOT_CHECKED} Nome, data, motivo e local são o que o próprio arquivo declara; o certificado de quem assinou não foi verificado.`,
    }),
    el("ul", { class: "signature-list" }, signatures.map(signatureItem)),
    ...(incomplete
      ? [
          el("p", { class: "signature-coverage attention" }, [
            icon("alert", 16),
            el("span", { text: MAY_HAVE_MORE }),
          ]),
        ]
      : []),
  );
}

function signatureItem(signature: Signature): HTMLElement {
  const coverage = COVERAGE[signature.coverage];
  const rows: Array<[string, string | null]> = [
    ["Data declarada", formatIsoDate(signature.signedAt)],
    ["Motivo", signature.reason],
    ["Local", signature.location],
  ];
  return el("li", { class: "signature" }, [
    el("strong", { class: "signature-name", text: signerLabel(signature) }),
    el(
      "dl",
      { class: "properties" },
      rows
        .filter(([, value]) => value !== null)
        .flatMap(([label, value]) => [el("dt", { text: label }), el("dd", { text: value ?? "" })]),
    ),
    el("p", { class: coverage.attention ? "signature-coverage attention" : "signature-coverage" }, [
      icon(coverage.icon, 16),
      el("span", { text: coverage.text }),
    ]),
  ]);
}
