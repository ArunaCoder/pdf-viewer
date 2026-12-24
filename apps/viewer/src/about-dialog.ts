// A tela Sobre: as versões e o diagnóstico, que são o que o suporte pergunta primeiro, e as
// licenças do que o app traz dentro.

import { copyText } from "./context-menu";
import { propertyList } from "./dialogs";
import { el } from "./dom";
import { about, recentLog, showLogFolder, toFailure } from "./ipc";
import { pdfjsLib } from "./pdfjs";
import { button, modal, toast } from "./ui";

/** O arquivo de licenças, na pasta `public/`, escrito por `scripts/licenses.ts`. */
const LICENSES_URL = "/licenses.txt";

type Versions = ReadonlyArray<readonly [label: string, value: string | null]>;

export async function showAbout(): Promise<void> {
  const { body, footer, close } = modal({
    title: "Violeta PDF",
    subtitle: "Leitor de PDF para Windows",
    icon: "paperclip",
    size: "sm",
  });
  footer.append(
    button({ label: "Licenças", onClick: () => void showLicenses() }),
    button({ label: "Fechar", variant: "primary", onClick: close }),
  );
  try {
    const { version, webview, system } = await about();
    const versions: Versions = [
      ["Violeta PDF", version],
      ["WebView2", webview],
      ["Sistema", system],
      ["pdf.js", pdfjsLib.version],
    ];
    body.append(propertyList(versions), supportSection(versions));
  } catch (error) {
    body.append(
      el("p", { class: "modal-text", text: toFailure(error).message, attrs: { role: "alert" } }),
    );
  }
}

function supportSection(versions: Versions): HTMLElement {
  const title = "Se algo deu errado";
  return el("section", { class: "about-support", attrs: { "aria-label": title } }, [
    el("h3", { text: title }),
    el("p", {
      class: "settings-note",
      text: "O diagnóstico traz as versões e os últimos registros do programa, sem os nomes nem os caminhos dos seus arquivos. Copie-o e cole na mensagem para quem ajuda você.",
    }),
    el("div", { class: "about-actions" }, [
      button({
        label: "Copiar diagnóstico",
        icon: "copy",
        variant: "soft",
        onClick: () => copyDiagnostics(versions),
      }),
      button({ label: "Abrir pasta de logs", icon: "folder-open", onClick: openLogFolder }),
    ]),
  ]);
}

async function copyDiagnostics(versions: Versions): Promise<void> {
  const log = await recentLog().catch(() => null);
  await copyText(diagnosticsText(versions, log), "Diagnóstico copiado.");
}

async function openLogFolder(): Promise<void> {
  try {
    await showLogFolder();
  } catch {
    toast("error", "Não foi possível abrir a pasta de logs. O diagnóstico ainda pode ser copiado.");
  }
}

/** O que se cola numa mensagem: uma versão por linha e o fim do log, `null` se ele não se leu. */
export function diagnosticsText(versions: Versions, log: string | null): string {
  const lines = versions.map(([label, value]) => `${label}: ${value ?? "desconhecida"}`);
  const records = log === null ? "não foi possível ler" : log || "nenhum";
  return [...lines, "", "Últimos registros:", records].join("\n");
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
