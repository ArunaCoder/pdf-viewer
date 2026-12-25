// A tela de quando o app não pôde iniciar: diz o que houve e o que fazer, no lugar de uma
// janela vazia. Não depende do pdf.js nem da casca, que são justamente o que pode ter falhado.

import { el } from "./dom";
import { type IconName, icon } from "./icons";
import { openExternalLink } from "./ipc";
import { MINIMUM_WEBVIEW, webviewVersion } from "./requirements";
import { button } from "./ui";

const WEBVIEW_PAGE = "https://developer.microsoft.com/microsoft-edge/webview2/";

/** O WebView2 é antigo demais para o app. */
export function outdatedWebviewScreen(): HTMLElement {
  const version = webviewVersion(navigator.userAgent);
  const installed = version === null ? "" : `, e a deste computador é a ${version}`;
  // Aqui, e não num aviso: os avisos usam recursos que um motor antigo pode não ter.
  const address = el("p", { attrs: { role: "status" } });
  return screen(
    "download",
    "Falta atualizar um componente do Windows",
    [
      el("p", {
        text: `O Violeta usa o Microsoft Edge WebView2 para mostrar os documentos. É preciso a versão ${MINIMUM_WEBVIEW} ou mais nova${installed}.`,
      }),
      el("ol", {}, [
        el("li", { text: "Abra a página da Microsoft e baixe o “Evergreen Bootstrapper”." }),
        el("li", { text: "Execute o arquivo baixado e espere terminar." }),
        el("li", { text: "Feche o Violeta e abra de novo." }),
      ]),
      el("p", {
        class: "muted",
        text: "Num computador da empresa, peça ao suporte de TI para atualizar o “WebView2 Runtime”.",
      }),
      address,
    ],
    button({
      label: "Abrir a página da Microsoft",
      icon: "external",
      variant: "primary",
      onClick: () =>
        openExternalLink(WEBVIEW_PAGE, "").catch(() => {
          address.textContent = `A página não abriu sozinha. O endereço é ${WEBVIEW_PAGE}`;
        }),
    }),
  );
}

/** O app falhou ao iniciar por outro motivo, que está no log. */
export function failedStartScreen(): HTMLElement {
  return screen(
    "alert",
    "O Violeta não conseguiu iniciar",
    [
      el("p", {
        text: "Tente de novo. Se continuar, feche-o e abra de novo, ou reinstale-o: seus arquivos não são afetados.",
      }),
    ],
    button({
      label: "Tentar de novo",
      icon: "rotate-cw",
      variant: "primary",
      onClick: () => window.location.reload(),
    }),
  );
}

function screen(
  name: IconName,
  title: string,
  body: readonly HTMLElement[],
  action: HTMLButtonElement,
): HTMLElement {
  return el("main", { class: "startup-screen" }, [
    el("div", { class: "startup-card", attrs: { role: "alert" } }, [
      el("span", { class: "startup-icon" }, [icon(name, 30)]),
      el("h1", { text: title }),
      ...body,
      action,
    ]),
  ]);
}
