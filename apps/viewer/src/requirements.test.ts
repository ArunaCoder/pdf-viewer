import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { MINIMUM_WEBVIEW, webviewVersion } from "./requirements";

describe("versão do WebView2", () => {
  it("lê a versão do Edge, e não a do Chrome que vem na mesma linha", () => {
    const agent =
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/130.0.0.0";
    expect(webviewVersion(agent)).toBe(130);
    expect(webviewVersion("Mozilla/5.0 (X11) AppleWebKit/605.1.15")).toBeNull();
  });

  it("o instalador exige a mesma que o app", () => {
    const config = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8")) as {
      bundle: { windows: { minimumWebview2Version: string } };
    };
    expect(config.bundle.windows.minimumWebview2Version).toBe(`${MINIMUM_WEBVIEW}.0.0.0`);
  });
});
