// A tela de Configurações. Cada mudança vale na hora e é guardada na hora: não há o que
// confirmar nem o que perder ao fechar.

import { el } from "./dom";
import { changeSettings, type Settings, settings } from "./settings";
import { button, modal } from "./ui";

type Group = keyof Settings;
type Name<G extends Group> = keyof Settings[G] & string;
/** As preferências de `G` cujo valor é um `Value`. */
type NameOf<G extends Group, Value> = {
  [N in Name<G>]: Settings[G][N] extends Value ? N : never;
}[Name<G>];

let rowCount = 0;

export function showSettings(): void {
  const { body, footer, close } = modal({ title: "Configurações", icon: "settings" });
  body.append(
    section("Aparência", null, [
      choice("appearance", "theme", "Tema", {
        system: "Igual ao do Windows",
        light: "Claro",
        dark: "Escuro",
      }),
    ]),
    section("Ao abrir um documento", "Vale para os próximos; os que já estão abertos não mudam.", [
      choice("reading", "zoom", "Zoom", {
        auto: "Automático",
        "page-width": "Ajustar à largura",
        "page-fit": "Página inteira",
        "page-actual": "Tamanho real",
      }),
      choice("reading", "scrollMode", "Rolagem", {
        vertical: "Vertical",
        horizontal: "Horizontal",
        wrapped: "Em grade",
        page: "Página por página",
      }),
      choice("reading", "spreadMode", "Páginas lado a lado", {
        none: "Não",
        odd: "Sim, em pares",
        even: "Sim, com a capa separada",
      }),
      toggle(
        "reading",
        "sidebar",
        "Mostrar o painel lateral",
        "Numa janela estreita ele começa fechado.",
      ),
      toggle("reading", "nightMode", "Leitura noturna", "Inverte as cores das páginas."),
    ]),
    section("Anexos", null, [
      toggle("attachments", "notice", "Avisar quando o documento tem anexos"),
    ]),
    section("Anotações", null, [
      text(
        "annotation",
        "author",
        "Seu nome",
        "Vai gravado no PDF, nas anotações que você fizer daqui em diante. Em branco, nenhum nome.",
      ),
    ]),
  );
  footer.append(button({ label: "Fechar", variant: "primary", onClick: close }));
}

function section(title: string, note: string | null, rows: HTMLElement[]): HTMLElement {
  return el("section", { class: "settings-section", attrs: { "aria-label": title } }, [
    el("h3", { text: title }),
    note === null ? null : el("p", { class: "settings-note", text: note }),
    ...rows,
  ]);
}

/** Uma preferência entre várias opções; faltar uma delas em `options` não passa no `tsc`. */
function choice<G extends Group, N extends NameOf<G, string>>(
  group: G,
  name: N,
  label: string,
  options: Record<Settings[G][N] & string, string>,
): HTMLElement {
  const control = el(
    "select",
    { class: "input settings-select" },
    Object.entries<string>(options).map(([value, text]) =>
      el("option", { text, attrs: { value } }),
    ),
  );
  control.value = String(settings()[group][name]);
  control.addEventListener("change", () => save(group, name, control.value as Settings[G][N]));
  return row(label, undefined, control);
}

/** Uma preferência que se liga e desliga. */
function toggle<G extends Group, N extends NameOf<G, boolean>>(
  group: G,
  name: N,
  label: string,
  hint?: string,
): HTMLElement {
  const control = el("input", { class: "settings-toggle", attrs: { type: "checkbox" } });
  control.checked = settings()[group][name] === true;
  control.addEventListener("change", () => save(group, name, control.checked as Settings[G][N]));
  return row(label, hint, control);
}

/** Uma preferência que se escreve, guardada quando a pessoa termina. */
function text<G extends Group, N extends NameOf<G, string>>(
  group: G,
  name: N,
  label: string,
  hint?: string,
): HTMLElement {
  const control = el("input", {
    class: "input settings-text-field",
    attrs: { type: "text", maxlength: "100", autocomplete: "off", spellcheck: "false" },
  });
  control.value = String(settings()[group][name]);
  control.addEventListener("change", () =>
    save(group, name, control.value.trim() as Settings[G][N]),
  );
  return row(label, hint, control);
}

function save<G extends Group, N extends Name<G>>(group: G, name: N, value: Settings[G][N]): void {
  void changeSettings({ [group]: { [name]: value } });
}

/** O nome e o controle dele. Clicar no nome aciona o controle, que é o alvo pequeno. */
function row(
  label: string,
  hint: string | undefined,
  control: HTMLInputElement | HTMLSelectElement,
): HTMLElement {
  rowCount += 1;
  const id = `setting-${rowCount}`;
  control.id = id;
  if (hint !== undefined) control.setAttribute("aria-describedby", `${id}-hint`);
  return el("div", { class: "settings-row" }, [
    el("span", { class: "settings-text" }, [
      el("label", { text: label, attrs: { for: id } }),
      hint === undefined
        ? null
        : el("span", { class: "settings-hint", text: hint, attrs: { id: `${id}-hint` } }),
    ]),
    control,
  ]);
}
