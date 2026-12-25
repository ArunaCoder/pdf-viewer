// Entrada do webview: estilos, tema, o registro de erros no log do app e a casca. A casca vem
// num `import()`, depois de conferido o que ela exige do motor: importada daqui de cima, ela
// quebraria antes de existir quem mostrasse o motivo.

import "pdfjs-dist/web/pdf_viewer.css";
import "./styles/tokens.css";
import "./styles/app.css";

import { error as logError } from "@tauri-apps/plugin-log";

import { byId } from "./dom";
import { webviewIsRecentEnough } from "./requirements";
import { followSidebarWidth } from "./sidebar-width";
import { failedStartScreen, outdatedWebviewScreen } from "./startup-screen";
import { adoptOldTheme, followTheme } from "./theme";
import { toast } from "./ui";

followTheme();
followSidebarWidth();

// Erro do webview vai para o mesmo arquivo de log do Rust, que é onde se investiga; e quem
// usa fica sabendo que algo falhou, em vez de esperar por uma tela que não vai mudar.
window.addEventListener("error", (event) => {
  // O navegador avisa assim que um tamanho mudou duas vezes no mesmo quadro: não é falha.
  if (event.message.startsWith("ResizeObserver loop")) return;
  void logError(`webview error: ${event.message} at ${event.filename}:${event.lineno}`);
  reportFailure();
});
window.addEventListener("unhandledrejection", (event) => {
  // O que o pdf.js interrompe porque o documento se fechou no meio da leitura também não é: não
  // há mais quem espere a resposta.
  if (event.reason instanceof Error && event.reason.name === "AbortException") {
    event.preventDefault();
    return;
  }
  void logError(`webview unhandled rejection: ${String(event.reason)}`);
  reportFailure();
});

function reportFailure(): void {
  toast(
    "error",
    "Algo não funcionou. Se o documento parou de responder, feche a aba e abra de novo.",
  );
}

const mount = byId("app");

if (webviewIsRecentEnough()) {
  adoptOldTheme()
    .then(() => import("./app"))
    .then(({ App }) => new App(mount).start())
    .catch((error: unknown) => {
      void logError(`webview failed to start: ${String(error)}`);
      mount.replaceChildren(failedStartScreen());
    });
} else {
  void logError(`webview is too old: ${navigator.userAgent}`);
  mount.replaceChildren(outdatedWebviewScreen());
}
