import { beforeEach, expect, it, vi } from "vitest";

import { IpcFailure } from "./ipc";
import { savedToast } from "./saved-notice";

const showSaved = vi.hoisted(() => vi.fn());
vi.mock("./ipc", async (original) => ({ ...(await original<object>()), showSaved }));

// O happy-dom não tem a Popover API; a camada em que o aviso aparece é conferida no navegador.
HTMLElement.prototype.showPopover = () => undefined;

beforeEach(() => {
  showSaved.mockReset();
  for (const node of document.querySelectorAll(".toast")) node.remove();
});

const labels = (): Array<string | null> =>
  [...document.querySelectorAll(".toast:not(.leaving) .toast-actions button")].map(
    (node) => node.textContent,
  );

const press = (label: string): void =>
  [...document.querySelectorAll<HTMLButtonElement>(".toast button")]
    .find((node) => node.textContent === label)
    ?.click();

it("o aviso leva à pasta pelo id do lugar, depois do que mais dá para fazer", async () => {
  showSaved.mockResolvedValue(undefined);
  savedToast("success", "Salvo em C:\\a.pdf", 7, { label: "Abrir", run: () => undefined });
  expect(labels()).toEqual(["Abrir", "Mostrar na pasta"]);
  press("Mostrar na pasta");
  await vi.waitFor(() => expect(showSaved).toHaveBeenCalledWith(7));
  expect(document.querySelector(".toast-error")).toBeNull();
});

it("sem nada gravado, não há pasta a mostrar", () => {
  savedToast("warning", "Nenhum anexo foi salvo", null);
  expect(labels()).toEqual([]);
});

it("o lugar esquecido e o arquivo que saiu de lá são ditos, em português", async () => {
  showSaved.mockRejectedValueOnce(new IpcFailure("unknown_place", "there is no saved place 7"));
  savedToast("success", "Salvo em C:\\a.pdf", 7);
  press("Mostrar na pasta");
  await vi.waitFor(() =>
    expect(document.querySelector(".toast-error .toast-text")?.textContent).toBe(
      "O Violeta não lembra mais onde este arquivo foi salvo. Procure-o pelo Explorador de Arquivos.",
    ),
  );
});
