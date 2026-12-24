// A tela de Configurações. Cada mudança vale na hora e é guardada na hora: não há o que
// confirmar nem o que perder ao fechar.

import { el, replaceChildren } from "./dom";
import { confirmForgetting } from "./forgetting";
import { clearRecent, openDefaultApps, toFailure } from "./ipc";
import { changeSettings, type Settings, settings } from "./settings";
import { THEME_NAMES } from "./theme";
import { button, modal, toast } from "./ui";
import type { Updates } from "./updates";

type Group = keyof Settings;
type Name<G extends Group> = keyof Settings[G] & string;
/** As preferências de `G` cujo valor é um `Value`. */
type NameOf<G extends Group, Value> = {
  [N in Name<G>]: Settings[G][N] extends Value ? N : never;
}[Name<G>];

const READING_NOTE =
  "Vale para os próximos. Os já abertos não mudam, e os que o Violeta lembra voltam como você os deixou.";

const LINKS_NOTE = "O Violeta mostra o destino e pergunta antes de abrir um link do documento.";

let rowCount = 0;

const UPDATES_NOTE =
  "É a única vez em que o Violeta usa a internet sozinho: ele pergunta ao GitHub, onde as versões são publicadas, qual é a mais nova. Nada sobre você ou os seus documentos é enviado.";

/**
 * `historyErased` é chamado quando o que o app lembrava da leitura deixou de existir;
 * `updates` é `null` no app que não se atualiza.
 */
export function showSettings(historyErased: () => void, updates: Updates | null): void {
  const { body, footer, close } = modal({ title: "Configurações", icon: "settings" });
  body.append(
    section("Aparência", null, [choice("appearance", "theme", "Tema", THEME_NAMES)]),
    section("Ao abrir um documento", READING_NOTE, [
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
      toggle("reading", "sidebar", "Mostrar o painel lateral", {
        hint: "Numa janela estreita ele começa fechado.",
      }),
      toggle("reading", "nightMode", "Leitura noturna", {
        hint: "Letra clara em papel escuro. As fotografias ficam como são, e a impressão não muda.",
      }),
    ]),
    section("Anexos", null, [
      toggle("attachments", "notice", "Avisar quando o documento tem anexos"),
    ]),
    section("Formulários", null, [
      toggle("forms", "calculate", "Fazer os cálculos do formulário", {
        hint: "Totais, formato e conferência dos campos, quando o PDF os traz. Correm isolados: não alcançam o computador, a internet nem outros documentos.",
      }),
    ]),
    section("Anotações", null, [
      text(
        "annotation",
        "author",
        "Seu nome",
        "Vai gravado no PDF, nas anotações que você fizer daqui em diante. Em branco, nenhum nome.",
      ),
    ]),
    linksSection(),
    defaultReaderSection(),
    privacySection(body, historyErased),
  );
  if (updates) body.append(updatesSection(updates));
  footer.append(button({ label: "Fechar", variant: "primary", onClick: close }));
}

/** Os sites que abrem sem perguntar. Entram pela própria pergunta; daqui eles saem. */
function linksSection(): HTMLElement {
  const list = el("div", { attrs: { tabindex: "-1" } });
  const render = (): void => {
    const { trustedSites } = settings().links;
    const rows = trustedSites.map((site) =>
      el("div", { class: "settings-row" }, [
        el("span", { class: "settings-site", text: site }),
        button({
          label: "Voltar a perguntar",
          variant: "soft",
          size: "sm",
          attrs: { "aria-label": `Voltar a perguntar antes de abrir ${site}` },
          onClick: () => forget(site),
        }),
      ]),
    );
    const heading =
      rows.length > 0 ? "Estes sites abrem sem perguntar:" : "Nenhum site abre sem perguntar.";
    replaceChildren(list, [el("p", { class: "settings-note", text: heading }), ...rows]);
  };
  const forget = (site: string): void => {
    const { trustedSites } = settings().links;
    const position = trustedSites.indexOf(site);
    void changeSettings({ links: { trustedSites: trustedSites.filter((one) => one !== site) } });
    render();
    // O botão acionado saiu com a linha: o foco passa para o da vizinha.
    const buttons = [...list.querySelectorAll("button")];
    (buttons[Math.min(position, buttons.length - 1)] ?? list).focus();
  };
  render();
  return section("Links", LINKS_NOTE, [list]);
}

/** Só o Windows muda o leitor padrão: daqui se vai à tela dele. */
function defaultReaderSection(): HTMLElement {
  const open = async (): Promise<void> => {
    try {
      await openDefaultApps();
    } catch {
      toast(
        "error",
        "O Windows não abriu a tela dele. Ela fica em Configurações, Aplicativos, Aplicativos padrão.",
      );
    }
  };
  return section("Leitor padrão", null, [
    el("div", { class: "settings-row" }, [
      el("span", { class: "settings-text" }, [
        el("span", { text: "Abrir com o Violeta os PDFs do computador" }),
        el("span", {
          class: "settings-hint",
          text: "O Windows mostra a tela dele, e a escolha é feita lá.",
        }),
      ]),
      button({
        label: "Tornar padrão",
        variant: "soft",
        size: "sm",
        onClick: () => void open(),
      }),
    ]),
  ]);
}

/** O que o app guarda sobre a leitura: desligar também apaga. */
function privacySection(body: HTMLElement, historyErased: () => void): HTMLElement {
  const resume = toggle("privacy", "resumeReading", "Continuar de onde parei", {
    hint: "Guarda a página, o zoom e o modo de exibição de cada documento.",
  });
  const tabs = toggle("privacy", "restoreTabs", "Reabrir as abas ao iniciar");
  const follow = (): void => {
    for (const control of [resume, tabs].flatMap((node) => [...node.querySelectorAll("input")])) {
      control.disabled = !settings().privacy.rememberDocuments;
    }
  };
  follow();
  body.addEventListener("change", follow);
  return section("Privacidade", "Tudo fica só neste computador. Desligar apaga o que havia.", [
    toggle("privacy", "rememberDocuments", "Lembrar os documentos abertos", {
      hint: "São os recentes da tela inicial, com os marcadores que você fez neles.",
      confirmOff: () =>
        confirmForgetting({ title: "Deixar de lembrar os documentos?", action: "Desligar" }),
      saved: () => {
        follow();
        historyErased();
      },
    }),
    resume,
    tabs,
    el("div", { class: "settings-row" }, [
      el("span", { class: "settings-text" }, [
        el("span", { text: "Histórico de leitura" }),
        el("span", {
          class: "settings-hint",
          text: "Os recentes, os marcadores, onde você parou em cada um e as abas da última vez.",
        }),
      ]),
      button({
        label: "Apagar",
        variant: "soft",
        size: "sm",
        attrs: { "aria-label": "Apagar o histórico de leitura" },
        onClick: () => eraseHistory(historyErased),
      }),
    ]),
  ]);
}

function updatesSection(updates: Updates): HTMLElement {
  return section("Atualizações", UPDATES_NOTE, [
    toggle("updates", "check", "Procurar versões novas", {
      hint: "Uma vez por dia, ao abrir o programa. Só instala se você aceitar.",
    }),
    el("div", { class: "settings-row" }, [
      el("span", { class: "settings-text" }, [el("span", { text: "Versão mais nova" })]),
      button({
        label: "Procurar agora",
        variant: "soft",
        size: "sm",
        onClick: () => updates.checkNow(),
      }),
    ]),
  ]);
}

async function eraseHistory(erased: () => void): Promise<void> {
  try {
    const accepted = await confirmForgetting({
      title: "Apagar o histórico de leitura?",
      action: "Apagar",
    });
    if (!accepted) return;
    await clearRecent();
    toast("success", "Histórico de leitura apagado.");
  } catch (error) {
    toast("error", toFailure(error).message);
  }
  erased();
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
  control.addEventListener("change", () => {
    void save(group, name, control.value as Settings[G][N]);
  });
  return row(label, undefined, control);
}

/**
 * Uma preferência que se liga e desliga. `confirmOff` pergunta antes de desligar: recusado, ela
 * fica como estava.
 */
function toggle<G extends Group, N extends NameOf<G, boolean>>(
  group: G,
  name: N,
  label: string,
  {
    hint,
    confirmOff,
    saved,
  }: { hint?: string; confirmOff?: () => Promise<boolean>; saved?: () => void } = {},
): HTMLElement {
  const control = el("input", { class: "settings-toggle", attrs: { type: "checkbox" } });
  control.checked = settings()[group][name] === true;
  const change = async (): Promise<void> => {
    if (!control.checked && confirmOff && !(await accepted(confirmOff))) {
      control.checked = true;
      return;
    }
    await save(group, name, control.checked as Settings[G][N]);
    saved?.();
  };
  control.addEventListener("change", () => void change());
  return row(label, hint, control);
}

/** A resposta de `question`; se ela não pôde ser feita, é como um não. */
async function accepted(question: () => Promise<boolean>): Promise<boolean> {
  try {
    return await question();
  } catch (error) {
    toast("error", toFailure(error).message);
    return false;
  }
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

function save<G extends Group, N extends Name<G>>(
  group: G,
  name: N,
  value: Settings[G][N],
): Promise<void> {
  return changeSettings({ [group]: { [name]: value } });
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
