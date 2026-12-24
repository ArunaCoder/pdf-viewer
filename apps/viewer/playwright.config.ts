import { defineConfig } from "@playwright/test";

// Trocável por ambiente: duas cópias do repositório podem testar ao mesmo tempo.
const PORT = Number(process.env.E2E_PORT ?? 1432);

// No Windows os testes rodam no Edge instalado, que é o motor do WebView2 em que o app vai
// ao ar; fora dele, no Chromium do Playwright, com a rolagem do botão do meio, que só o
// Windows liga e que toma o clique de quem não a recusa.
const browser =
  process.platform === "win32"
    ? { channel: "msedge" }
    : { launchOptions: { args: ["--enable-blink-features=MiddleClickAutoscroll"] } };

export default defineConfig({
  testDir: "e2e",
  outputDir: "../../reports/e2e",
  fullyParallel: true,
  forbidOnly: true,
  // Teste que só passa na segunda tentativa esconde uma corrida: aqui ele reprova.
  retries: 0,
  workers: 2,
  reporter: [["list"]],
  timeout: 30_000,
  use: {
    baseURL: `http://localhost:${PORT}`,
    viewport: { width: 1360, height: 900 },
    locale: "pt-BR",
    // O tema das preferências é o do sistema; aqui, o sistema está no escuro.
    colorScheme: "dark",
    timezoneId: "America/Sao_Paulo",
    ...browser,
  },
  webServer: {
    command: `npm run preview -- --port ${PORT}`,
    port: PORT,
    reuseExistingServer: false,
  },
});
