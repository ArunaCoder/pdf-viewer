// Entrada do webview: estilos, tema, o registro de erros no log do app e a casca. A casca vem
// num `import()`, depois de conferido o que ela exige do motor: importada daqui de cima, ela
// quebraria antes de existir quem mostrasse o motivo.

import "pdfjs-dist/web/pdf_viewer.css";
import "./styles/tokens.css";
import "./styles/app.css";

import { error as logError } from "@tauri-apps/plugin-log";

import { byId } from "./dom";
import { webviewIsRecentEnough } from "./requirements";
import { applySidebarWidth, storedSidebarWidth } from "./sidebar-width";
import { failedStartScreen, outdatedWebviewScreen } from "./startup-screen";
import { applyTheme, storedTheme } from "./theme";
import { toast } from "./ui";

applyTheme(storedTheme());
applySidebarWidth(storedSidebarWidth());

// Erro do webview vai para o mesmo arquivo de log do Rust, que é onde se investiga; e quem
// usa fica sabendo que algo falhou, em vez de esperar por uma tela que não vai mudar.
window.addEventListener("error", (event) => {
  // O navegador avisa assim que um tamanho mudou duas vezes no mesmo quadro: não é falha.
  if (event.message.startsWith("ResizeObserver loop")) return;
  void logError(`webview error: ${event.message} at ${event.filename}:${event.lineno}`);
  reportFailure();
});
window.addEventListener("unhandledrejection", (event) => {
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
  import("./app")
    .then(({ App }) => new App(mount).start())
    .catch((error: unknown) => {
      void logError(`webview failed to start: ${String(error)}`);
      mount.replaceChildren(failedStartScreen());
    });
} else {
  void logError(`webview is too old: ${navigator.userAgent}`);
  mount.replaceChildren(outdatedWebviewScreen());
}
