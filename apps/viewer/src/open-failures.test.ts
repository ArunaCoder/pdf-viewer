import { beforeEach, describe, expect, it } from "vitest";

import type { OpenFailure } from "./ipc";
import { reportFailures } from "./open-failures";

// O happy-dom não tem a Popover API; a camada em que o aviso aparece é conferida no navegador.
HTMLElement.prototype.showPopover = () => undefined;

const failure = (name: string, code: OpenFailure["error"]["code"] = "not_a_pdf"): OpenFailure => ({
  name,
  error: { code, message: "diagnostic" },
});

const shown = (): Array<string | null> =>
  [...document.querySelectorAll(".toast:not(.leaving) .toast-text")].map(
    (node) => node.textContent,
  );

function press(label: string): void {
  const buttons = [...document.querySelectorAll<HTMLButtonElement>(".toast:not(.leaving) button")];
  const found = buttons.find((node) => (node.title || node.textContent) === label);
  if (!found) throw new Error(`button not found: ${label}`);
  found.click();
}

/** O aviso da falha anterior foi lido, e a próxima começa do zero. */
beforeEach(() => {
  for (const node of document.querySelectorAll<HTMLButtonElement>(
    ".toast [title='Fechar aviso']",
  )) {
    node.click();
  }
  for (const node of document.querySelectorAll(".toast, dialog")) node.remove();
});

describe("os arquivos que não abriram", () => {
  it("um só diz o nome e o motivo", () => {
    reportFailures([failure("ata.pdf", "file_not_found")]);
    expect(shown()).toEqual([
      "ata.pdf: O arquivo não está mais nesta pasta. Ele pode ter sido movido, renomeado ou apagado.",
    ]);
  });

  it("os que chegam aos poucos se somam num aviso, e a lista traz todos", () => {
    reportFailures([failure("ata.pdf")]);
    reportFailures([failure("lei.pdf", "access_denied"), failure("mapa.pdf")]);
    reportFailures([failure("nota.pdf")]);
    expect(shown()).toEqual(["4 arquivos não puderam ser abertos."]);
    press("Ver quais");
    const rows = [...document.querySelectorAll(".open-failures li")];
    expect(rows.map((row) => row.querySelector("strong")?.textContent)).toEqual([
      "ata.pdf",
      "lei.pdf",
      "mapa.pdf",
      "nota.pdf",
    ]);
    expect(rows[1]?.querySelector("span")?.textContent).toContain("O Windows não deu permissão");
  });

  it("a falha que chega não tira o foco de quem já estava no aviso", () => {
    reportFailures([failure("ata.pdf")]);
    document.querySelector<HTMLButtonElement>(".toast [title='Fechar aviso']")?.focus();
    reportFailures([failure("lei.pdf")]);
    expect(document.activeElement?.textContent).toBe("Ver quais");
  });

  it("o mesmo arquivo, pelo mesmo motivo, conta uma vez", () => {
    reportFailures([failure("ata.pdf")]);
    reportFailures([failure("ata.pdf")]);
    expect(shown()).toHaveLength(1);
    expect(shown()[0]).toMatch(/^ata\.pdf: /);
  });

  it("depois de fechado o aviso, a conta recomeça", () => {
    reportFailures([failure("ata.pdf"), failure("lei.pdf")]);
    press("Fechar aviso");
    reportFailures([failure("nota.pdf")]);
    expect(shown()[0]).toMatch(/^nota\.pdf: /);
    reportFailures([]);
    expect(shown()).toHaveLength(1);
  });
});
