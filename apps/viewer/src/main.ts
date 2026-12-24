// Entrada do webview: estilos, tema, o registro de erros no log do app e a casca. A casca vem
// num `import()`, depois de conferido o que ela exige do motor: importada daqui de cima, ela
// quebraria antes de existir quem mostrasse o motivo.

import "pdfjs-dist/web/pdf_viewer.css";
import "./styles/tokens.css";
import "./styles/app.css";

import { error as logError } from "@tauri-apps/plugin-log";

import { byId } from "./dom";
import { webviewIsRecentEnough } from "./requirements";
import { failedStartScreen, outdatedWebviewScreen } from "./startup-screen";
import { applyTheme, storedTheme } from "./theme";

applyTheme(storedTheme());

// Erro do webview vai para o mesmo arquivo de log do Rust: é lá que se investiga.
window.addEventListener("error", (event) => {
  void logError(`webview error: ${event.message} at ${event.filename}:${event.lineno}`);
});
window.addEventListener("unhandledrejection", (event) => {
  void logError(`webview unhandled rejection: ${String(event.reason)}`);
});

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
