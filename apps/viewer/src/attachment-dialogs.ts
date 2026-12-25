// As perguntas que se fazem antes de entregar um anexo ao sistema, ou de abrir muitos. A resposta
// padrão — a do botão em destaque, a do foco inicial e a do Esc — é sempre a que não arrisca nada.

import { nameList, riskNote } from "./attachment-notes";
import { el } from "./dom";
import { countLabel, typeLabel } from "./format";
import type { Attachment, OpenRisk } from "./ipc";
import { button, modal } from "./ui";

interface Choice<T> {
  label: string;
  answer: T;
}

/** Pergunta com as opções dadas; a última é a segura. Fechar o diálogo responde `null`. */
function ask<T>(title: string, content: HTMLElement[], choices: Choice<T>[]): Promise<T | null> {
  const { dialog, body, footer, close, closed } = modal({
    title,
    icon: "shield-alert",
    size: "sm",
  });
  dialog.setAttribute("role", "alertdialog");
  body.id = "attachment-question";
  dialog.setAttribute("aria-describedby", body.id);
  let given: T | null = null;
  const buttons = choices.map(({ label, answer }, index) =>
    button({
      label,
      variant: index === choices.length - 1 ? "primary" : "ghost",
      onClick: () => {
        given = answer;
        close();
      },
    }),
  );
  body.append(...content);
  footer.append(...buttons);
  buttons.at(-1)?.focus();
  return closed.then(() => given);
}

/** Se o usuário quer mesmo abrir, no programa padrão, um anexo de tipo que pede cuidado. */
export async function confirmOpen(attachment: Attachment, risk: OpenRisk): Promise<boolean> {
  const { type, reason } = riskNote(risk);
  const answer = await ask(
    "Abrir este anexo?",
    [
      el("dl", { class: "properties question-names" }, [
        el("dt", { text: "Nome" }),
        el("dd", { text: attachment.fileName }),
        el("dt", { text: "Tipo" }),
        el("dd", { text: `${type} (${typeLabel(attachment)})` }),
      ]),
      el("p", { class: "modal-text", text: reason }),
      el("p", { class: "modal-text", text: "Abra só se você confia em quem enviou este PDF." }),
    ],
    [
      { label: "Abrir mesmo assim", answer: true },
      { label: "Cancelar", answer: false },
    ],
  );
  return answer === true;
}

/**
 * O que fazer, ao salvar vários, com os anexos que executam código: salvar também, deixá-los
 * de fora ou, com `null`, desistir. `others` é quantos vão além deles.
 */
export function askAboutBlocked(
  blocked: Attachment[],
  others: number,
): Promise<"include" | "skip" | null> {
  const alone = blocked.length === 1 && others === 0;
  const include = {
    label: alone ? "Salvar mesmo assim" : "Salvar todos",
    answer: "include" as const,
  };
  const skip = {
    label: others === 1 ? "Salvar só o outro" : "Salvar só os outros",
    answer: "skip" as const,
  };
  return ask<"include" | "skip" | null>(
    "Anexos que executam código",
    [
      el("p", {
        class: "modal-text question-names",
        text: `${countLabel(blocked.length, "anexo pode", "anexos podem")} executar código no computador: ${nameList(blocked.map((attachment) => attachment.fileName))}.`,
      }),
      el("p", {
        class: "modal-text",
        text: "Salvar não executa nada. Antes de abrir um arquivo assim, verifique-o com o antivírus.",
      }),
    ],
    others > 0 ? [include, skip] : [include, { label: "Cancelar", answer: null }],
  );
}

/** Se a pessoa quer mesmo abrir `count` anexos, cada um numa aba. */
export async function confirmManyTabs(count: number): Promise<boolean> {
  const answer = await ask(
    `Abrir ${count} PDFs em abas?`,
    [
      el("p", {
        class: "modal-text",
        text: "São muitas abas de uma vez. Para abrir só alguns, marque-os na lista antes.",
      }),
    ],
    [
      { label: "Abrir todos", answer: true },
      { label: "Cancelar", answer: false },
    ],
  );
  return answer === true;
}
