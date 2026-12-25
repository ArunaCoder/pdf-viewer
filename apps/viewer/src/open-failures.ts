// Os arquivos que não abriram. Quem abre vários de uma vez recebe cada falha no seu tempo, e um
// aviso só conta todas: um por arquivo cobriria a página, e os que passassem do limite da pilha
// sairiam sem ninguém os ler.

import { el } from "./dom";
import { type OpenFailure, toFailure } from "./ipc";
import { button, modal, toast } from "./ui";

interface Reason {
  name: string;
  message: string;
}

/** As falhas que ninguém leu ainda, na ordem em que chegaram. */
let unread: Reason[] = [];

export function reportFailures(failures: readonly OpenFailure[]): void {
  const news = failures.map(({ name, error }) => ({ name, message: toFailure(error).message }));
  if (news.length === 0) return;
  const isNew = ({ name, message }: Reason): boolean =>
    !news.some((other) => other.name === name && other.message === message);
  unread = [...unread.filter(isNew), ...news];
  const read = (): Reason[] => {
    const all = unread;
    unread = [];
    return all;
  };
  const [only, ...others] = unread;
  if (!only) return;
  const options = { key: "open-failures", refused: () => void read() };
  if (others.length === 0) toast("error", `${only.name}: ${only.message}`, undefined, options);
  else {
    toast(
      "error",
      `${unread.length} arquivos não puderam ser abertos.`,
      { label: "Ver quais", run: () => showFailures(read()) },
      options,
    );
  }
}

function showFailures(failures: readonly Reason[]): void {
  const { body, footer, close } = modal({ title: "Arquivos que não abriram", icon: "alert" });
  body.append(
    el(
      "ul",
      { class: "open-failures", attrs: { role: "list" } },
      failures.map(({ name, message }) =>
        el("li", {}, [el("strong", { text: name }), el("span", { text: message })]),
      ),
    ),
  );
  footer.append(button({ label: "Fechar", variant: "primary", onClick: close }));
}
