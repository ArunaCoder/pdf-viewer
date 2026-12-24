// A tela Sobre: as versões, que são o que o suporte pergunta primeiro, e as licenças do que o
// app traz dentro.

import { copyText } from "./context-menu";
import { propertyList } from "./dialogs";
import { el } from "./dom";
import { about, toFailure } from "./ipc";
import { pdfjsLib } from "./pdfjs";
import { button, modal } from "./ui";

/** O arquivo de licenças, na pasta `public/`: a distribuição o preenche. */
const LICENSES_URL = "/licenses.txt";

export async function showAbout(): Promise<void> {
  const { body, footer, close } = modal({
    title: "Violeta PDF",
    subtitle: "Leitor de PDF para Windows",
    icon: "paperclip",
    size: "sm",
  });
  let versions: Array<[label: string, value: string | null]> = [];
  const copy = button({
    label: "Copiar versões",
    icon: "copy",
    attrs: { disabled: "" },
    onClick: () => copyText(versionsText(versions), "Versões copiadas."),
  });
  footer.append(
    button({ label: "Licenças", onClick: () => void showLicenses() }),
    copy,
    button({ label: "Fechar", variant: "primary", onClick: close }),
  );
  try {
    const { version, webview, system } = await about();
    versions = [
      ["Violeta PDF", version],
      ["WebView2", webview],
      ["Sistema", system],
      ["pdf.js", pdfjsLib.version],
    ];
    body.append(propertyList(versions));
    copy.disabled = false;
  } catch (error) {
    body.append(
      el("p", { class: "modal-text", text: toFailure(error).message, attrs: { role: "alert" } }),
    );
  }
}

/** Uma versão por linha, para colar numa mensagem. */
export function versionsText(versions: ReadonlyArray<readonly [string, string | null]>): string {
  return versions.map(([label, value]) => `${label}: ${value ?? "desconhecida"}`).join("\n");
}

async function showLicenses(): Promise<void> {
  const { body, footer, close } = modal({
    title: "Licenças",
    subtitle: "O software de terceiros que faz parte do Violeta PDF",
    icon: "file-text",
    size: "lg",
  });
  footer.append(button({ label: "Fechar", variant: "primary", onClick: close }));
  // Rolar o texto com as setas, sem mouse, exige que ele receba o foco.
  body.tabIndex = 0;
  const response = await fetch(LICENSES_URL).catch(() => null);
  body.append(
    response?.ok
      ? el("pre", { class: "licenses", text: await response.text() })
      : el("p", {
          class: "modal-text",
          text: "O arquivo de licenças não foi encontrado. Reinstalar o programa o traz de volta.",
          attrs: { role: "alert" },
        }),
  );
}
