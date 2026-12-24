// O diálogo de extrair páginas: quais, o que muda no arquivo novo, e a gravação dele.

import { currentPiece, extractPages, factsOf, type OpenPdf, wasEdited } from "./assembly";
import { assembleAndSave, explain, notesBox, waitingNote } from "./assembly-dialog";
import { extractionNotes, extractionRefusal, newFileSize, type PdfFacts } from "./assembly-notes";
import { el } from "./dom";
import { currentPageText, radio, radioOption, rangeInput, rangeProblem } from "./page-choice";
import { describePositions, type Numbering, pageListText, selectPages } from "./print-plan";
import { button, type Modal, modal } from "./ui";

const PROBLEM_ID = "extract-error";
const NOTES_ID = "extract-notes";

/** Pergunta que páginas do documento vão para um arquivo novo, e o grava. */
export async function showExtraction(source: OpenPdf): Promise<void> {
  const dialog = modal({
    title: "Extrair páginas",
    subtitle: source.info.name,
    icon: "scissors",
    size: "md",
  });
  dialog.body.append(waitingNote("Lendo o documento…"));
  dialog.footer.append(button({ label: "Cancelar", onClick: dialog.close }));
  let facts: PdfFacts;
  try {
    facts = await factsOf(source.pdf);
  } catch {
    explain(dialog, "Não foi possível ler a estrutura deste PDF, e sem ela não há o que extrair.");
    return;
  }
  if (!dialog.dialog.open) return;
  const refusal = extractionRefusal(facts);
  if (refusal === null) showForm(dialog, source, facts);
  else explain(dialog, refusal);
}

function showForm(dialog: Modal, source: OpenPdf, facts: PdfFacts): void {
  const numbering: Numbering = {
    total: facts.pages,
    current: source.page,
    labels: source.labels,
  };
  const current = radio("extract-pages", "current", true);
  const range = radio("extract-pages", "range", false);
  const typed = rangeInput(range, PROBLEM_ID);
  const problem = el("p", { class: "field-error", attrs: { id: PROBLEM_ID, role: "alert" } });
  const summary = el("p", { class: "form-summary", attrs: { role: "status" } });
  const notes = notesBox(NOTES_ID);

  const chosen = (): number[] | null =>
    selectPages(
      { scope: range.checked ? "range" : "current", range: typed.value, parity: "both" },
      numbering,
    );
  const refresh = (): void => {
    const pages = chosen() ?? [];
    summary.textContent = pages.length === 0 ? "" : summaryOf(pages);
    notes.show(extractionNotes(facts, Math.max(pages.length, 1), source.password !== null));
    problem.textContent = "";
    typed.removeAttribute("aria-invalid");
  };
  const summaryOf = (pages: number[]): string =>
    // Com números do documento, o intervalo diz também que páginas são essas.
    source.labels && range.checked
      ? `${newFileSize(pages.length)}: ${describePositions(pages)} do original.`
      : `${newFileSize(pages.length)}.`;
  const submit = async (): Promise<void> => {
    const pages = chosen();
    if (pages === null) {
      problem.textContent = rangeProblem(numbering);
      typed.setAttribute("aria-invalid", "true");
      typed.focus();
      return;
    }
    await assembleAndSave(dialog, {
      problem,
      build: async (signal) => extractPages(await currentPiece(source), pages, signal),
      origins: [{ kind: "document", id: source.info.id }],
      pages: pageListText(pages, source.labels),
      done: (path) =>
        pages.length === 1
          ? `Página salva em ${path}`
          : `${pages.length} páginas salvas em ${path}`,
    });
  };

  const form = el(
    "form",
    {
      class: "form",
      attrs: { id: "extract-form", novalidate: "" },
      on: {
        input: refresh,
        submit: (event) => {
          event.preventDefault();
          void submit();
        },
      },
    },
    [
      el("fieldset", { class: "form-group" }, [
        el("legend", { text: "Páginas" }),
        radioOption(current, currentPageText(numbering)),
        el("div", { class: "form-row" }, [radioOption(range, "Intervalo"), typed]),
      ]),
      problem,
      summary,
      notes.root,
      el("p", {
        class: "form-hint",
        text: wasEdited(source)
          ? "Este documento não muda. O que você preencheu nele vai junto, mesmo sem ter salvado."
          : "Este documento não muda.",
      }),
    ],
  );
  refresh();
  dialog.body.replaceChildren(form);
  dialog.footer.replaceChildren(
    button({ label: "Cancelar", onClick: dialog.close }),
    button({
      label: "Extrair…",
      icon: "scissors",
      variant: "primary",
      attrs: { type: "submit", form: form.id, "aria-describedby": NOTES_ID },
    }),
  );
  current.focus();
}
