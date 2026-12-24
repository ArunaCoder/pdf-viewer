// O diálogo de impressão: que páginas, em que folha, e a espera enquanto elas são desenhadas.

import { el } from "./dom";
import { currentPageText, radio, radioOption, rangeInput, rangeProblem } from "./page-choice";
import {
  describePositions,
  isPaperName,
  LOW_RESOLUTION,
  type Numbering,
  PAPERS,
  type PageParity,
  type PageScope,
  type PaperName,
  selectPages,
} from "./print-plan";
import { button, modal } from "./ui";

export interface PrintOptions {
  pages: number[];
  /** A folha em que cada página se ajusta; `null` imprime no tamanho real. */
  paper: PaperName | null;
}

/** O tamanho escolhido vale até o app fechar: quem usa Ofício não o escolhe a cada vez. */
const remembered: { fit: boolean; paper: PaperName } = { fit: true, paper: "a4" };

/** Diz que o autor não deixa imprimir; resolve quando o aviso fecha. */
export function explainDenied(name: string): Promise<void> {
  const { body, footer, close, closed } = modal({
    title: "Impressão não permitida",
    subtitle: name,
    icon: "lock",
    size: "sm",
  });
  const ok = button({ label: "Entendi", variant: "primary", onClick: close });
  body.append(
    el("p", {
      class: "modal-text",
      text: "Quem criou este PDF não permite imprimi-lo. Se você precisa dele em papel, peça ao autor uma versão liberada.",
    }),
  );
  footer.append(ok);
  ok.focus();
  return closed;
}

function select(
  options: ReadonlyArray<readonly [string, string]>,
  value: string,
  label?: string,
): HTMLSelectElement {
  const node = el(
    "select",
    {
      class: "input form-select",
      attrs: label === undefined ? {} : { "aria-label": label },
    },
    options.map(([key, text]) => el("option", { text, attrs: { value: key } })),
  );
  node.value = value;
  return node;
}

/** O formulário do diálogo; os números de página são os da barra. */
export function optionsForm(
  numbering: Numbering,
  lowOnly: boolean,
  onSubmit: (options: PrintOptions) => void,
): { root: HTMLFormElement; focus: () => void } {
  const { total, labels } = numbering;
  const all = radio("print-pages", "all", true);
  const current = radio("print-pages", "current", false);
  const range = radio("print-pages", "range", false);
  const typed = rangeInput(range, "print-error");
  const parity = select(
    [
      ["both", "Ímpares e pares"],
      ["odd", "Só as ímpares"],
      ["even", "Só as pares"],
    ],
    "both",
  );
  const fit = radio("print-size", "fit", remembered.fit);
  const actual = radio("print-size", "actual", !remembered.fit);
  const paper = select(
    Object.entries(PAPERS).map(([name, { label }]) => [name, label] as const),
    remembered.paper,
    "Folha",
  );
  paper.addEventListener("input", () => {
    fit.checked = true;
  });
  const summary = el("p", { class: "form-summary", attrs: { role: "status" } });
  const problem = el("p", { class: "field-error", attrs: { id: "print-error", role: "alert" } });

  const choice = (): { pages: number[] } | { message: string } => {
    const scope: PageScope = range.checked ? "range" : current.checked ? "current" : "all";
    const pages = selectPages(
      { scope, range: typed.value, parity: parity.value as PageParity },
      numbering,
    );
    if (pages === null) return { message: rangeProblem(numbering) };
    if (pages.length === 0) {
      return {
        message: `Não há página ${parity.value === "odd" ? "ímpar" : "par"} para imprimir.`,
      };
    }
    return { pages };
  };
  const summaryOf = (pages: number[]): string => {
    const count = pages.length;
    if (count === 0) return "";
    const amount = count === 1 ? "Sai 1 página" : `Saem ${count} páginas`;
    // Com números do documento, uma parte dele diz também que páginas do arquivo são essas.
    if (!labels || current.checked || count === total) return `${amount}.`;
    return `${amount}: ${describePositions(pages)} do arquivo.`;
  };
  const refresh = (): void => {
    parity.disabled = current.checked;
    const chosen = choice();
    summary.textContent = summaryOf("pages" in chosen ? chosen.pages : []);
    problem.textContent = "";
    typed.removeAttribute("aria-invalid");
  };
  const submit = (): void => {
    const chosen = choice();
    if ("message" in chosen) {
      problem.textContent = chosen.message;
      if (range.checked) {
        typed.setAttribute("aria-invalid", "true");
        typed.focus();
      }
      return;
    }
    remembered.fit = fit.checked;
    if (isPaperName(paper.value)) remembered.paper = paper.value;
    onSubmit({ pages: chosen.pages, paper: remembered.fit ? remembered.paper : null });
  };

  const root = el(
    "form",
    {
      class: "form",
      attrs: { id: "print-form", novalidate: "" },
      on: {
        input: refresh,
        submit: (event) => {
          event.preventDefault();
          submit();
        },
      },
    },
    [
      lowOnly
        ? el("p", {
            class: "form-notice",
            text: `Quem criou este PDF só permite imprimir em baixa resolução: as páginas saem a ${LOW_RESOLUTION} pontos por polegada.`,
          })
        : null,
      el("fieldset", { class: "form-group" }, [
        el("legend", { text: "Páginas" }),
        radioOption(all, total === 1 ? "Todas (1 página)" : `Todas (${total} páginas)`),
        radioOption(current, currentPageText(numbering)),
        el("div", { class: "form-row" }, [radioOption(range, "Intervalo"), typed]),
        el("label", { class: "form-row" }, [el("span", { text: "Quais delas" }), parity]),
        problem,
      ]),
      el("fieldset", { class: "form-group" }, [
        el("legend", { text: "Tamanho" }),
        el("div", { class: "form-row" }, [radioOption(fit, "Ajustar à folha"), paper]),
        radioOption(actual, "Tamanho real de cada página"),
      ]),
      summary,
      el("p", {
        class: "form-hint",
        text: "A folha gira sozinha para as páginas deitadas. Impressora, cópias e frente e verso ficam na próxima janela.",
      }),
    ],
  );
  refresh();
  return { root, focus: () => all.focus() };
}

/** A barra de progresso, com a página em preparo. */
export function progressView(total: number): {
  root: HTMLElement;
  advance: (page: number, done: number) => void;
  current: () => number;
} {
  const text = el("p", { class: "modal-text" });
  const bar = el("progress", {
    class: "print-progress",
    attrs: { max: String(total), value: "0", "aria-label": "Preparando as páginas" },
  });
  let page = 0;
  return {
    root: el("div", { class: "print-preparing" }, [text, bar]),
    advance: (next, done) => {
      page = next;
      bar.value = done;
      text.textContent = `Preparando a página ${done + 1} de ${total}…`;
    },
    current: () => page,
  };
}
