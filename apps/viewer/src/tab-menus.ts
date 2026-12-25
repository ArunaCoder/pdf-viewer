// Os menus que falam das abas: o de uma delas e a lista de todas.

import { shortcutText } from "./commands";
import { copyText } from "./context-menu";
import { distinctNames, folderOf } from "./document-names";
import type { DocumentView } from "./document-view";
import { commandEntry, type MenuEntry } from "./ui";

/** O que os menus pedem à casca. */
export interface TabActions {
  activate(view: DocumentView): void;
  close(view: DocumentView): void;
  /** Fecha `closing` um a um; `keep` fica à vista se a ativa estiver entre elas. */
  closeAll(closing: DocumentView[], keep: DocumentView): void;
  move(view: DocumentView, index: number): void;
  /** Traz de volta a última aba fechada. */
  reopen(): void;
  /** Mostra o arquivo como ele está agora no disco. */
  reload(view: DocumentView): void;
  showInFolder(view: DocumentView): void;
  /** Põe a aba ao lado da que está em uso, com a tela dividida. */
  openBeside(view: DocumentView): void;
  /** Os itens da divisão da tela. */
  splitEntries(): MenuEntry[];
}

/** As abas, na ordem da tela, e as que estão à vista: a em uso e, com a tela dividida, a outra. */
export interface TabSet {
  readonly views: readonly DocumentView[];
  readonly active: DocumentView | null;
  readonly beside: DocumentView | null;
}

/** O menu da aba `view`. O atalho só aparece na ativa, que é a de quem ele fala. */
export function tabEntries(
  view: DocumentView,
  { views, active, beside }: TabSet,
  actions: TabActions,
): MenuEntry[] {
  const index = views.indexOf(view);
  const shown = view === active || view === beside;
  const { path } = view.info;
  const others = views.filter((other) => other !== view);
  const right = views.slice(index + 1);
  const shortcut = (id: Parameters<typeof shortcutText>[0]): { shortcut?: string } =>
    view === active ? { shortcut: shortcutText(id) } : {};
  return [
    { label: "Fechar", icon: "x", ...shortcut("closeTab"), run: () => actions.close(view) },
    {
      label: "Fechar as outras",
      disabled: others.length === 0,
      run: () => actions.closeAll(others, view),
    },
    {
      label: "Fechar as da direita",
      disabled: right.length === 0,
      run: () => actions.closeAll(right, view),
    },
    commandEntry("reopenTab", { icon: "rotate-ccw", run: () => actions.reopen() }),
    { separator: true },
    ...(shown
      ? actions.splitEntries()
      : [{ label: "Abrir ao lado", icon: "split", run: () => actions.openBeside(view) } as const]),
    { separator: true },
    {
      label: "Mover para a esquerda",
      icon: "arrow-left",
      disabled: index === 0,
      ...shortcut("moveTabLeft"),
      run: () => actions.move(view, index - 1),
    },
    {
      label: "Mover para a direita",
      icon: "arrow-right",
      disabled: right.length === 0,
      ...shortcut("moveTabRight"),
      run: () => actions.move(view, index + 1),
    },
    { separator: true },
    {
      label: "Recarregar do disco",
      icon: "rotate-cw",
      disabled: path === null,
      ...shortcut("reload"),
      run: () => actions.reload(view),
    },
    {
      label: "Mostrar na pasta",
      icon: "folder-open",
      disabled: path === null,
      run: () => actions.showInFolder(view),
    },
    {
      label: "Copiar caminho",
      icon: "copy",
      disabled: path === null,
      run: () => void copyText(path ?? "", "Caminho copiado."),
    },
  ];
}

/** O nome de cada aba, com a pasta nas que têm o mesmo nome. */
export function tabNames(views: readonly DocumentView[]): string[] {
  return distinctNames(
    views.map(({ info }) => ({
      name: info.name,
      folder: info.path === null ? null : folderOf(info.path),
    })),
  );
}

/** Todas as abas, com a que está em uso marcada. */
export function tabListEntries(
  { views, active, beside }: TabSet,
  actions: TabActions,
): MenuEntry[] {
  const names = tabNames(views);
  return views.map((view, index) => {
    const label = [
      names[index] ?? view.info.name,
      ...(view === beside ? ["ao lado"] : []),
      ...(view.state.modified ? ["não salvo"] : []),
    ].join(" — ");
    return {
      label,
      title: view.info.path ?? `${view.info.name} (anexo)`,
      kind: "choice",
      checked: view === active,
      run: () => actions.activate(view),
    };
  });
}
