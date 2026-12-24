// Os diálogos da anotação: o aviso de que o documento não a permite e o texto do comentário.

import { el } from "./dom";
import { button, modal } from "./ui";

/** Explica por que o documento não pode ser anotado. */
export function explainForbidden(name: string): Promise<void> {
  const { body, footer, close, closed } = modal({
    title: "Anotação não permitida",
    subtitle: name,
    icon: "lock",
    size: "sm",
  });
  const ok = button({ label: "Entendi", variant: "primary", onClick: close });
  body.append(
    el("p", {
      class: "modal-text",
      text: "Quem criou este PDF não permite anotar nele. Se você precisa marcar ou comentar o documento, peça ao autor uma versão liberada.",
    }),
  );
  footer.append(ok);
  ok.focus();
  return closed;
}

/** Pede o texto do comentário; `null` se a pessoa desistir. Vazio é apagar o que havia. */
export function askComment(current: string): Promise<string | null> {
  const { dialog, body, footer, close, closed } = modal({
    title: current === "" ? "Comentar" : "Editar comentário",
    icon: "comment",
    size: "sm",
    // Um clique em falso fora da caixa não pode levar o texto escrito.
    dismissible: false,
  });
  const field = el("textarea", {
    class: "input comment-field",
    attrs: { "aria-label": "Comentário", rows: "5" },
  });
  field.value = current;
  body.append(field);
  return new Promise((resolve) => {
    const answer = (value: string | null): void => {
      resolve(value);
      close();
    };
    dialog.addEventListener("cancel", () => resolve(null));
    void closed.then(() => resolve(null));
    field.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && event.ctrlKey) answer(field.value.trim());
    });
    footer.append(
      button({ label: "Cancelar", onClick: () => answer(null) }),
      ...(current === ""
        ? []
        : [button({ label: "Apagar", variant: "soft", onClick: () => answer("") })]),
      button({ label: "Salvar", variant: "primary", onClick: () => answer(field.value.trim()) }),
    );
    field.focus();
  });
}
