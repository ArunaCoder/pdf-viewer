import { cpSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";

import { defineConfig } from "vite";

// A porta é fixa (strictPort) porque o tauri.conf.json aponta para ela no devUrl.
const host = process.env.TAURI_DEV_HOST;

/// Os recursos que o pdf.js busca em runtime, por URL, e que o bundler não enxerga: os
/// CMaps das fontes CJK, as 14 fontes padrão, os decodificadores WebAssembly (JPEG 2000,
/// JBIG2, perfis de cor), o perfil ICC e os ícones das anotações sem aparência própria.
/// Copiados para `public/pdfjs/` a cada build — a pasta é derivada e ignorada pelo git —, saem
/// no `dist/` servidos pela própria origem do app, que é o que a CSP `default-src 'self'`
/// permite.
const PDFJS_ASSETS: Array<{ from: string; to: string; only?: RegExp }> = [
  ...["cmaps", "standard_fonts", "wasm", "iccs"].map((dir) => ({ from: dir, to: dir })),
  // O resto da pasta são os botões do visualizador do pdf.js, que o app não usa.
  { from: "web/images", to: "images", only: /^annotation-.*\.svg$/ },
];

function copyPdfjsAssets(): void {
  for (const { from, to, only } of PDFJS_ASSETS) {
    const source = fileURLToPath(new URL(`node_modules/pdfjs-dist/${from}`, import.meta.url));
    const target = fileURLToPath(new URL(`public/pdfjs/${to}`, import.meta.url));
    cpSync(source, target, {
      recursive: true,
      filter: (path) => path === source || !only || only.test(basename(path)),
    });
  }
}

copyPdfjsAssets();

/// A CSP de produção, lida de onde o Tauri a lê: o `vite preview`, que serve o build aos
/// testes de interface, roda sob a mesma régua do app instalado.
function productionCsp(): string {
  const path = fileURLToPath(new URL("src-tauri/tauri.conf.json", import.meta.url));
  const config = JSON.parse(readFileSync(path, "utf8")) as {
    app: { security: { csp: string } };
  };
  return config.app.security.csp;
}

export default defineConfig({
  // Tauri cuida do clear screen; preserva os logs do Rust no terminal.
  clearScreen: false,
  server: {
    port: 1430,
    strictPort: true,
    host: host ?? false,
    ...(host ? { hmr: { protocol: "ws", host, port: 1431 } } : {}),
    // A recompilação de src-tauri é do Cargo.
    watch: { ignored: ["**/src-tauri/**"] },
  },
  preview: { headers: { "Content-Security-Policy": productionCsp() } },
  build: {
    // WebView2 é Chromium atual: o `await` de topo de módulo que carrega o pdf.js
    // (`src/pdfjs.ts`) não precisa de transpilação.
    target: "es2022",
    // O worker do pdf.js tem ~1,3 MB minificado, e o app o carrega do disco, não da rede:
    // o aviso de chunk grande do Vite é sobre tempo de download, que aqui não existe.
    chunkSizeWarningLimit: 1400,
  },
});
