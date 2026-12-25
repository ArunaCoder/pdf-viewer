// As assinaturas digitais do documento: a faixa discreta no topo e a lista. Quem lê e confere é
// o Rust, e só quando a pessoa pede; o que se diz de cada resposta está em `signature-notes.ts`.

import { el } from "./dom";
import { icon } from "./icons";
import {
  type Signature,
  type SignatureCheck,
  type SignatureListing,
  toFailure,
  type VerifiedListing,
  type VerifiedSignature,
} from "./ipc";
import {
  changesNote,
  contentNote,
  declaredRows,
  LEVEL_ICONS,
  LIMITS,
  MAY_HAVE_MORE,
  type Note,
  noticeText,
  periodNote,
  type SignatureReading,
  signerName,
  trustNote,
  verdictNote,
  verifiedNotice,
} from "./signature-notes";
import { button, modal, removeFocused } from "./ui";

const CHECK = "Conferir assinaturas";

/** A faixa no topo do documento assinado, que aparece quando há o que dizer. */
export class SignatureNotice {
  /** O lugar da faixa: o leitor de tela só anuncia o que entra numa região que ele já conhecia. */
  readonly root = el("div", { attrs: { role: "status" } });
  private readonly band: HTMLElement;
  private readonly icon = el("span", { class: "notice-icon" });
  private readonly text = el("p", { class: "notice-text" });
  private readonly details: HTMLButtonElement;
  private dismissed = false;

  constructor(open: () => void) {
    this.details = button({ label: CHECK, variant: "soft", size: "sm", onClick: open });
    this.band = el(
      "section",
      { class: "notice", attrs: { "aria-label": "Assinaturas do documento" } },
      [
        this.icon,
        this.text,
        this.details,
        button({
          icon: "x",
          title: "Ocultar aviso",
          size: "sm",
          onClick: () => {
            this.dismissed = true;
            removeFocused(this.band);
          },
        }),
      ],
    );
  }

  /** O que se leu, sem conferir. */
  show(reading: SignatureReading): void {
    const text = noticeText(reading);
    this.details.hidden = reading === "unreadable";
    this.nameButton(CHECK);
    this.text.textContent = text ?? "";
    delete this.band.dataset.level;
    this.icon.replaceChildren(icon("signature", 18));
    if (text === null) removeFocused(this.band);
    else if (!this.dismissed && !this.band.isConnected) this.root.append(this.band);
  }

  /** O que se apurou, no lugar do que só se tinha lido. */
  showVerified(listing: VerifiedListing): void {
    const { level, text } = verifiedNotice(listing);
    this.nameButton("Ver assinaturas");
    this.text.textContent = text;
    this.band.dataset.level = level;
    this.icon.replaceChildren(icon(LEVEL_ICONS[level], 18));
  }

  /** O que se sabe das assinaturas agora, conferidas ou não; `null` se não há nenhuma. */
  get summary(): string | null {
    return this.text.textContent || null;
  }

  private nameButton(label: string): void {
    const text = this.details.querySelector("span");
    if (text) text.textContent = label;
  }
}

/**
 * O diálogo com a lista das assinaturas. Abre com o que o arquivo declara e confere em seguida;
 * `verify` devolve a mesma resposta enquanto o arquivo for o mesmo.
 */
export function showSignatures(
  name: string,
  listing: SignatureListing,
  verify: () => Promise<VerifiedListing>,
): void {
  const { dialog, body, footer, close } = modal({
    title: "Assinaturas do documento",
    subtitle: name,
    icon: "signature",
    size: "md",
  });
  footer.append(button({ label: "Fechar", variant: "primary", onClick: close }));
  const status = el("p", { class: "signature-status", attrs: { role: "status" } });
  const failure = el("div", { class: "signature-failure", attrs: { role: "alert" } });
  const list = el("ul", { class: "signature-list" });
  body.append(
    el("p", { class: "modal-text", text: LIMITS }),
    status,
    failure,
    list,
    ...(listing.incomplete
      ? [noteLine({ icon: "alert", level: "caution", text: MAY_HAVE_MORE })]
      : []),
  );

  const run = async (): Promise<void> => {
    failure.replaceChildren();
    status.classList.remove("visually-hidden");
    status.textContent = "Conferindo as assinaturas…";
    list.replaceChildren(...listing.signatures.map((signature) => signatureItem(signature)));
    list.setAttribute("aria-busy", "true");
    try {
      const verified = await verify();
      list.replaceChildren(
        ...verified.signatures.map((signature) => signatureItem(signature, answers(signature))),
      );
      // A lista diz tudo a quem a vê; quem a ouve recebe o resumo.
      status.classList.add("visually-hidden");
      status.textContent = verifiedNotice(verified).text;
    } catch (error) {
      status.textContent = "";
      failure.replaceChildren(
        noteLine({
          icon: "alert",
          level: "unknown",
          text: `As assinaturas não foram conferidas. ${toFailure(error).message}`,
        }),
        button({
          label: "Tentar de novo",
          variant: "soft",
          size: "sm",
          onClick: () => {
            dialog.focus();
            void run();
          },
        }),
      );
    } finally {
      list.removeAttribute("aria-busy");
    }
  };
  void run();
}

/** Uma assinatura: o nome, o que se apurou dela e, por fim, o que só o arquivo declara. */
function signatureItem(
  signature: Signature & { check?: SignatureCheck },
  checked: readonly Node[] = [],
): HTMLElement {
  const { name, source } = signerName(signature);
  const declared = declaredRows(signature);
  return el("li", { class: "signature" }, [
    el("div", {}, [
      el("strong", { class: "signature-name", text: name }),
      source === null ? null : el("p", { class: "signature-source", text: source }),
    ]),
    ...checked,
    declared.length > 0
      ? el(
          "dl",
          { class: "properties" },
          declared.flatMap(([label, value]) => [
            el("dt", { text: label }),
            el("dd", { text: value }),
          ]),
        )
      : null,
  ]);
}

/** O veredito e as três respostas em que ele se apoia, cada uma à parte. */
function answers(signature: VerifiedSignature): Node[] {
  const { certificate } = signature.check;
  const verdict = noteLine(verdictNote(signature));
  verdict.classList.add("signature-verdict");
  const issuer = certificate?.issuer ?? null;
  return [
    verdict,
    el("dl", { class: "properties signature-answers" }, [
      el("dt", { text: "Conteúdo" }),
      el("dd", {}, [noteLine(contentNote(signature))]),
      el("dt", { text: "Certificado" }),
      el("dd", {}, [
        issuer === null ? null : el("p", { text: `Emitido por ${issuer}.` }),
        noteLine(trustNote(signature.check)),
        certificate ? noteLine(periodNote(certificate)) : null,
      ]),
      el("dt", { text: "Depois dela" }),
      el("dd", {}, [noteLine(changesNote(signature.check))]),
    ]),
  ];
}

function noteLine({ icon: name, level, text }: Note): HTMLElement {
  return el("p", { class: "signature-note", dataset: { level } }, [
    icon(name, 16),
    el("span", { text }),
  ]);
}
