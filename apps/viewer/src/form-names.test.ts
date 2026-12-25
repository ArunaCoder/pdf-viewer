import { describe, expect, it } from "vitest";

import { el } from "./dom";
import { nameFormFields } from "./form-names";
import type { EventBus } from "./pdfjs";

type Attributes = Record<string, string>;
type Objects = Map<string, object[]> | null;

const SEX: Objects = new Map([
  ["nome", [{ id: "1R", type: "text" }]],
  [
    "pessoa.sexo",
    [
      { id: "7R", exportValues: "M" },
      { id: "8R", exportValues: "F" },
    ],
  ],
  ["limpar", [{ id: "9R", type: "button" }]],
]);

/** O nome que um campo, na caixa que o pdf.js põe em volta dele, ganha com a página desenhada. */
async function nameOf(
  tag: "input" | "select" | "a",
  field: Attributes,
  box: Attributes,
  read = async (): Promise<Objects> => SEX,
): Promise<string | null> {
  const node = el(tag, { attrs: field });
  const source = { div: el("div", {}, [el("section", { attrs: box }, [node])]) };
  const on = (_name: string, listener: (event: unknown) => void): void => listener({ source });
  nameFormFields({ on } as unknown as EventBus, read);
  await new Promise((done) => setTimeout(done));
  return node.getAttribute("aria-label");
}

describe("nome dos campos do formulário", () => {
  it("é a descrição que o autor deu", async () => {
    const box = { class: "textWidgetAnnotation", title: "Nome completo" };
    expect(await nameOf("input", { name: "a.nome[0]" }, box)).toBe("Nome completo");
  });

  it("sem descrição, é o nome do campo no arquivo, sem o caminho até ele", async () => {
    const box = { class: "choiceWidgetAnnotation" };
    const field = { name: "formulario[0].pagina1[0].estado[0]" };
    expect(await nameOf("select", field, box)).toBe("estado");
  });

  it("na opção de um grupo, diz também qual ela é", async () => {
    const box = { class: "buttonWidgetAnnotation radioButton", "data-annotation-id": "8R" };
    const field = { type: "radio", name: "pessoa.sexo" };
    expect(await nameOf("input", field, box)).toBe("sexo: F");
    const failed = () => Promise.reject(new Error("no field data"));
    expect(await nameOf("input", field, box, failed), "sem a opção, o nome fica").toBe("sexo");
  });

  it("o botão, que não traz o nome consigo, ganha o que o arquivo lhe dá", async () => {
    const box = { class: "buttonWidgetAnnotation pushButton", "data-annotation-id": "9R" };
    expect(await nameOf("a", { href: "" }, box)).toBe("limpar");
  });

  it("não inventa nome para o que não tem, nem mexe no que não é campo", async () => {
    expect(await nameOf("a", { href: "" }, { class: "buttonWidgetAnnotation" })).toBeNull();
    expect(await nameOf("a", { href: "x" }, { class: "linkAnnotation", title: "Site" })).toBeNull();
  });
});
