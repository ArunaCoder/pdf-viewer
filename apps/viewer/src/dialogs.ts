// Os diálogos do documento: a pergunta com alternativas, a senha do PDF protegido e as
// propriedades.

import { withLocalZone } from "./annotation-data";
import { el } from "./dom";
import { formatBytes, formatDate } from "./format";
import type { IconName } from "./icons";
import { type PDFDocumentProxy, pdfjsLib } from "./pdfjs";
import { button, modal, toast } from "./ui";

export interface Question<Value extends string> {
  title: string;
  subtitle: string;
  icon: IconName;
  /** Um parágrafo por item. */
  text: string[];
  /** As saídas além de Cancelar, que toda pergunta tem; a principal nasce com o foco. */
  choices: ReadonlyArray<{ label: string; value: Value; primary?: boolean }>;
}

/** Faz uma pergunta e devolve a escolha; `null` para Cancelar, Esc, o X ou o clique fora. */
export function ask<Value extends string>(question: Question<Value>): Promise<Value | null> {
  const { dialog, body, footer, close, closed } = modal({
    title: question.title,
    subtitle: question.subtitle,
    icon: question.icon,
    size: "sm",
  });
  // O foco vai direto ao botão principal: sem a descrição, o leitor de tela pularia o texto.
  body.id = `${dialog.getAttribute("aria-labelledby")}-text`;
  dialog.setAttribute("aria-describedby", body.id);
  body.append(...question.text.map((text) => el("p", { class: "modal-text", text })));
  // A tecla que abriu a pergunta, se ainda estiver apertada, não a responde.
  dialog.addEventListener("keydown", (event) => {
    if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault();
  });
  return new Promise((resolve) => {
    // A resposta vale no clique ou no Esc: o `close` do diálogo só chega depois, e um atalho
    // apertado nesse meio-tempo encontraria a pergunta ainda em aberto.
    const answer = (value: Value | null) => () => {
      resolve(value);
      close();
    };
    dialog.addEventListener("cancel", () => resolve(null));
    void closed.then(() => resolve(null));
    footer.append(button({ label: "Cancelar", onClick: answer(null) }));
    for (const { label, value, primary } of question.choices) {
      const choice = button({
        label,
        variant: primary ? "primary" : "soft",
        onClick: answer(value),
      });
      footer.append(choice);
      if (primary) choice.focus();
    }
  });
}

/**
 * Pede a senha do PDF; `null` se o usuário desistir ou se `signal` avisar que o documento já
 * não existe. `retry` diz que a senha anterior estava errada.
 */
export async function askPassword(
  name: string,
  retry: boolean,
  signal?: AbortSignal,
): Promise<string | null> {
  if (signal?.aborted) return null;
  const { body, footer, close, closed } = modal({
    title: "PDF protegido",
    subtitle: name,
    icon: "lock",
    size: "sm",
    // Fechar aqui é desistir do documento: só por um gesto que diga isso.
    dismissible: false,
    instant: retry,
  });
  const error = el("p", {
    class: "field-error",
    text: retry ? "Senha incorreta. Tente de novo." : "",
    attrs: { id: "password-error" },
  });
  const capsLock = el("p", {
    class: "field-hint",
    text: "A tecla Caps Lock está ligada.",
    attrs: { role: "status" },
  });
  capsLock.hidden = true;
  const input = el("input", {
    class: "input",
    attrs: {
      type: "password",
      placeholder: "Senha do documento",
      autocomplete: "off",
      spellcheck: "false",
      "aria-label": "Senha do documento",
      "aria-describedby": "password-error",
      "aria-invalid": String(retry),
    },
    on: { input: () => showError("") },
  });
  for (const type of ["keydown", "keyup"] as const) {
    input.addEventListener(type, (event) => {
      capsLock.hidden = !event.getModifierState("CapsLock");
    });
  }
  const showError = (message: string): void => {
    error.textContent = message;
    input.setAttribute("aria-invalid", String(message !== ""));
  };
  let answer: string | null = null;
  const submit = (): void => {
    if (input.value.length === 0) {
      showError("Digite a senha do documento.");
      input.focus();
      return;
    }
    answer = input.value;
    close();
  };
  const form = el(
    "form",
    {
      class: "password-form",
      on: {
        submit: (event) => {
          event.preventDefault();
          submit();
        },
      },
    },
    [
      el("p", {
        class: "modal-text",
        text: "Este PDF é protegido por senha. Ela abre o documento e também os anexos dele.",
      }),
      el("div", { class: "password-field" }, [input, revealButton(input)]),
      error,
      capsLock,
    ],
  );
  body.append(form);
  footer.append(
    button({ label: "Cancelar e fechar", onClick: close }),
    button({ label: "Desbloquear", variant: "primary", onClick: submit }),
  );
  signal?.addEventListener("abort", close);
  input.focus();
  await closed;
  signal?.removeEventListener("abort", close);
  if (answer === null && !signal?.aborted) {
    toast("info", `${name} foi fechado: a senha não foi informada.`);
  }
  return answer;
}

/** O botão que mostra e esconde o que se digita em `input`. */
function revealButton(input: HTMLInputElement): HTMLButtonElement {
  const toggle = button({
    icon: "eye",
    title: "Mostrar senha",
    attrs: { "aria-pressed": "false" },
    onClick: () => {
      const shown = input.type === "text";
      input.type = shown ? "password" : "text";
      toggle.setAttribute("aria-pressed", String(!shown));
      toggle.classList.toggle("active", !shown);
      toggle.title = shown ? "Mostrar senha" : "Esconder senha";
      input.focus();
    },
  });
  return toggle;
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
  PDFFormatVersion?: unknown;
  IsLinearized?: unknown;
  IsAcroFormPresent?: unknown;
  IsXFAPresent?: unknown;
  IsSignaturesPresent?: unknown;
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

/** As propriedades do documento: metadados do PDF e do arquivo. */
export async function showProperties(
  pdf: PDFDocumentProxy,
  name: string,
  path: string | null,
  size: number,
): Promise<void> {
  const { body, footer, close } = modal({
    title: "Propriedades",
    subtitle: name,
    icon: "info",
    size: "md",
  });
  body.append(el("p", { class: "modal-text", text: "Lendo as propriedades…" }));
  footer.append(button({ label: "Fechar", variant: "primary", onClick: close }));

  const file: Row[] = [
    ["Tamanho do arquivo", formatBytes(size)],
    ["Local", path ?? "Aberto a partir de um anexo"],
  ];
  try {
    body.replaceChildren(propertyList([...(await documentRows(pdf)), ...file]));
  } catch {
    // O PDF com defeito não diz nada de si; o que se sabe do arquivo continua valendo.
    body.replaceChildren(
      el("p", {
        class: "modal-text",
        text: "Não foi possível ler as propriedades deste PDF: a estrutura dele está danificada.",
        attrs: { role: "alert" },
      }),
      propertyList(file),
    );
  }
}

type Row = readonly [label: string, value: string | null];

async function documentRows(pdf: PDFDocumentProxy): Promise<Row[]> {
  const [{ info }, firstPage] = await Promise.all([pdf.getMetadata(), pdf.getPage(1)]);
  const dictionary = info as InfoDictionary;
  const viewport = firstPage.getViewport({ scale: 1 });
  // 72 pontos por polegada, 25,4 mm por polegada.
  const millimetres = (points: number): string => String(Math.round((points / 72) * 25.4));
  return [
    ["Título", text(dictionary.Title)],
    ["Autor", text(dictionary.Author)],
    ["Assunto", text(dictionary.Subject)],
    ["Palavras-chave", text(dictionary.Keywords)],
    ["Criado em", pdfDate(dictionary.CreationDate)],
    ["Modificado em", pdfDate(dictionary.ModDate)],
    ["Aplicativo", text(dictionary.Creator)],
    ["Produtor do PDF", text(dictionary.Producer)],
    ["Versão do PDF", text(dictionary.PDFFormatVersion)],
    ["Páginas", String(pdf.numPages)],
    ["Tamanho da página", `${millimetres(viewport.width)} × ${millimetres(viewport.height)} mm`],
    ["Formulário", yesNo(dictionary.IsAcroFormPresent)],
    [
      "Assinaturas digitais",
      dictionary.IsSignaturesPresent === true ? "Presentes (validade não conferida)" : "Não",
    ],
    ["Otimizado para web", yesNo(dictionary.IsLinearized)],
  ];
}

/** Uma lista de nome e valor; o valor que não existe aparece como travessão. */
export function propertyList(rows: readonly Row[]): HTMLElement {
  return el(
    "dl",
    { class: "properties" },
    rows.flatMap(([label, value]) => [
      el("dt", { text: label }),
      el("dd", { text: value ?? "—", class: value === null ? "muted" : "" }),
    ]),
  );
}
