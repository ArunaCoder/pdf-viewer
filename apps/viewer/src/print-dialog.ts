// O diálogo de impressão: que páginas, em que folha, e a espera enquanto elas são desenhadas.

import { el } from "./dom";
import { labelOf, pageName } from "./page-labels";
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

function radio(group: string, value: string, checked: boolean): HTMLInputElement {
  const input = el("input", { attrs: { type: "radio", name: group, value } });
  input.checked = checked;
  return input;
}

function select(
  options: ReadonlyArray<readonly [string, string]>,
  value: string,
  label?: string,
): HTMLSelectElement {
  const node = el(
    "select",
    {
      class: "input print-select",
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
  const { current: currentPage, total, labels } = numbering;
  const number = (page: number): string => labelOf(labels, page) ?? String(page);
  const all = radio("print-pages", "all", true);
  const current = radio("print-pages", "current", false);
  const range = radio("print-pages", "range", false);
  const rangeInput = el("input", {
    class: "input print-range",
    attrs: {
      type: "text",
      placeholder: "1-3, 7",
      autocomplete: "off",
      spellcheck: "false",
      "aria-label": "Intervalo de páginas",
      "aria-describedby": "print-error",
    },
    on: {
      input: () => {
        range.checked = true;
      },
    },
  });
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
  const summary = el("p", { class: "print-summary", attrs: { role: "status" } });
  const problem = el("p", { class: "field-error", attrs: { id: "print-error", role: "alert" } });

  const choice = (): { pages: number[] } | { message: string } => {
    const scope: PageScope = range.checked ? "range" : current.checked ? "current" : "all";
    const pages = selectPages(
      { scope, range: rangeInput.value, parity: parity.value as PageParity },
      numbering,
    );
    if (pages === null) {
      return {
        message:
          total === 1
            ? `Este documento só tem a página ${number(1)}.`
            : `Digite páginas de ${number(1)} a ${number(total)}, separadas por vírgula. O hífen marca uma faixa.`,
      };
    }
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
    rangeInput.removeAttribute("aria-invalid");
  };
  const submit = (): void => {
    const chosen = choice();
    if ("message" in chosen) {
      problem.textContent = chosen.message;
      if (range.checked) {
        rangeInput.setAttribute("aria-invalid", "true");
        rangeInput.focus();
      }
      return;
    }
    remembered.fit = fit.checked;
    if (isPaperName(paper.value)) remembered.paper = paper.value;
    onSubmit({ pages: chosen.pages, paper: remembered.fit ? remembered.paper : null });
  };

  const option = (input: HTMLInputElement, text: string): HTMLElement =>
    el("label", { class: "print-option" }, [input, el("span", { text })]);
  const root = el(
    "form",
    {
      class: "print-form",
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
            class: "print-notice",
            text: `Quem criou este PDF só permite imprimir em baixa resolução: as páginas saem a ${LOW_RESOLUTION} pontos por polegada.`,
          })
        : null,
      el("fieldset", { class: "print-group" }, [
        el("legend", { text: "Páginas" }),
        option(all, total === 1 ? "Todas (1 página)" : `Todas (${total} páginas)`),
        option(
          current,
          number(currentPage) === String(currentPage)
            ? `Página atual (${currentPage})`
            : `Página atual: ${pageName(labels, currentPage, total)}`,
        ),
        el("div", { class: "print-row" }, [option(range, "Intervalo"), rangeInput]),
        el("label", { class: "print-row" }, [el("span", { text: "Quais delas" }), parity]),
        problem,
      ]),
      el("fieldset", { class: "print-group" }, [
        el("legend", { text: "Tamanho" }),
        el("div", { class: "print-row" }, [option(fit, "Ajustar à folha"), paper]),
        option(actual, "Tamanho real de cada página"),
      ]),
      summary,
      el("p", {
        class: "print-hint",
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
