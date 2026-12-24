import { expect, test, vi } from "vitest";
import { diagnosticsText } from "./about-dialog";

vi.mock("./pdfjs", () => ({ pdfjsLib: { version: "6.4.299" } }));

test("o diagnóstico diz as versões e o fim do log, e o que faltou", () => {
  const versions = [
    ["Violeta PDF", "0.1.0"],
    ["WebView2", null],
  ] as const;
  expect(diagnosticsText(versions, "[WARN] x\n[ERROR] y")).toBe(
    "Violeta PDF: 0.1.0\nWebView2: desconhecida\n\nÚltimos registros:\n[WARN] x\n[ERROR] y",
  );
  expect(diagnosticsText(versions, "")).toMatch(/Últimos registros:\nnenhum$/);
  expect(diagnosticsText(versions, null)).toMatch(/Últimos registros:\nnão foi possível ler$/);
});
