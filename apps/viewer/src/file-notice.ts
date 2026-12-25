// A faixa do documento cujo arquivo mudou no disco. Ela só aparece quando o app não pode
// recarregar sozinho, porque a pessoa perderia alguma coisa ou seria interrompida.

import { el } from "./dom";
import { icon } from "./icons";
import { button, removeFocused } from "./ui";

export class FileNotice {
  /** O lugar da faixa, vazio enquanto não há o que avisar. */
  readonly root = el("div", { attrs: { role: "status" } });

  constructor(private readonly reload: () => void) {}

  show(): void {
    if (this.root.hasChildNodes()) return;
    this.root.append(
      el("section", { class: "notice", attrs: { "aria-label": "Arquivo alterado" } }, [
        el("span", { class: "notice-icon" }, [icon("rotate-cw", 18)]),
        el("p", {
          class: "notice-text",
          text: "Este arquivo mudou no disco. Aqui você ainda vê a versão anterior.",
        }),
        button({ label: "Recarregar", variant: "soft", size: "sm", onClick: this.reload }),
        button({
          icon: "x",
          title: "Continuar com esta versão",
          size: "sm",
          onClick: () => this.hide(),
        }),
      ]),
    );
  }

  hide(): void {
    for (const band of this.root.children) removeFocused(band);
  }
}
