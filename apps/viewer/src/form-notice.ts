// A faixa que avisa que os totais de um formulário podem não estar certos. Um total errado, ou
// em branco, sai no arquivo como se fosse bom: por isso o aviso fica até a pessoa o ocultar.

import { el } from "./dom";
import { icon } from "./icons";
import { button } from "./ui";

/** Por que os totais pedem conferência, do que menos pesa ao que mais pesa. */
const REASONS = ["off", "signed", "unknown", "partial", "stopped"] as const;
export type CalculationProblem = (typeof REASONS)[number];

const TEXTS: Record<CalculationProblem, string> = {
  off: "Este formulário tem cálculos, e eles estão desligados nas Configurações.",
  signed:
    "Este formulário tem cálculos, e o Violeta não os faz num documento assinado, para não mexer no que foi assinado.",
  unknown:
    "Este formulário tem cálculos, e o Violeta não os faz sem saber se o documento é assinado: as assinaturas não puderam ser lidas.",
  partial: "Parte dos cálculos deste formulário não funcionou.",
  stopped: "Os cálculos deste formulário demoraram demais ou falharam, e foram interrompidos.",
};

export class CalculationNotice {
  readonly root: HTMLElement;
  private readonly text = el("p", { class: "notice-text", attrs: { role: "status" } });
  private shown: CalculationProblem | null = null;

  constructor() {
    this.root = el(
      "section",
      { class: "notice", attrs: { "aria-label": "Cálculos do formulário" } },
      [
        el("span", { class: "notice-icon attention" }, [icon("alert", 18)]),
        this.text,
        button({
          icon: "x",
          title: "Ocultar aviso",
          size: "sm",
          onClick: () => {
            this.root.hidden = true;
          },
        }),
      ],
    );
    this.root.hidden = true;
  }

  /** Mostra o aviso; o que a pessoa ocultou só volta por um motivo mais grave. */
  show(problem: CalculationProblem): void {
    if (this.shown !== null && REASONS.indexOf(problem) <= REASONS.indexOf(this.shown)) return;
    this.shown = problem;
    this.root.hidden = false;
    this.text.textContent = `${TEXTS[problem]} Confira os totais antes de enviar.`;
  }

  /** O motivo do aviso acabou. */
  settle(problem: CalculationProblem): void {
    if (this.shown !== problem) return;
    this.shown = null;
    this.root.hidden = true;
  }
}
