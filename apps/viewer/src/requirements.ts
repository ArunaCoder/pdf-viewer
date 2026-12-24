// O que o app exige do WebView2, conferido antes de carregar o pdf.js: num motor antigo ele
// quebra ao iniciar, e o que sobra é uma janela vazia.

/**
 * A versão do Edge WebView2 a partir da qual o app funciona. É a primeira com o
 * `Math.sumPrecise`, a função mais nova que o pdf.js chama sem ter outra no lugar. O
 * instalador exige a mesma (`minimumWebview2Version` no `tauri.conf.json`).
 */
export const MINIMUM_WEBVIEW = 147;

/** Se o motor tem as funções mais novas que o pdf.js chama; quem as tem, tem as outras. */
export function webviewIsRecentEnough(): boolean {
  return "sumPrecise" in Math && "getOrInsertComputed" in Map.prototype;
}

/** A versão do WebView2 em uso, como o motor a declara; `null` se ele não for um Edge. */
export function webviewVersion(userAgent: string): number | null {
  const version = /\bEdg\/(\d+)/.exec(userAgent)?.[1];
  return version === undefined ? null : Number(version);
}
