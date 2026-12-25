// As preferências, do lado do webview: o que está valendo e quem quer saber quando muda.
//
// Quem as guarda e valida é o Rust (`src-tauri/src/settings.rs`, que diz também como se
// acrescenta uma). Ele as põe em `window.startupSettings` antes de qualquer script da página,
// para o primeiro desenho já sair certo.

import { toFailure, updateSettings } from "./ipc";
import { DEFAULT_SETTINGS } from "./settings-defaults.generated";
import { toast } from "./ui";

export type ThemeChoice = "system" | "light" | "dark";
export type ZoomChoice = "auto" | "page-width" | "page-fit" | "page-actual";
export type ScrollModeName = "vertical" | "horizontal" | "wrapped" | "page";
export type SpreadModeName = "none" | "odd" | "even";

/** A forma do fio de `Settings`, travada lá por teste. */
export interface Settings {
  appearance: {
    theme: ThemeChoice;
    /** Em pixels, dentro de `SIDEBAR_WIDTH`. */
    sidebarWidth: number;
  };
  /** Como um documento é mostrado ao abrir. */
  reading: {
    zoom: ZoomChoice;
    scrollMode: ScrollModeName;
    spreadMode: SpreadModeName;
    sidebar: boolean;
    nightMode: boolean;
  };
  attachments: {
    /** Se um aviso conta que o documento que abriu tem anexos. */
    notice: boolean;
  };
  forms: {
    /** Se os formulários fazem as contas que trazem prontas. */
    calculate: boolean;
  };
  /** Com que se anota: o escolhido por último em cada ferramenta. */
  annotation: {
    /** O nome gravado nas anotações novas; vazio, nenhum. */
    author: string;
    highlightColor: string;
    highlightSize: number;
    textColor: string;
    textSize: number;
    drawingColor: string;
    drawingSize: number;
    /** Em por cento. */
    drawingOpacity: number;
  };
  /** O que o app guarda sobre a leitura; sem a primeira, as outras não têm onde guardar. */
  privacy: {
    rememberDocuments: boolean;
    resumeReading: boolean;
    restoreTabs: boolean;
  };
  links: {
    /** Os sites que abrem sem perguntar. Daqui só se tira: quem põe é a pergunta do Rust. */
    trustedSites: string[];
  };
  updates: {
    /** Se procura uma versão nova do app sem ninguém pedir. */
    check: boolean;
  };
}

/** O que muda, por grupo; o resto fica como está. */
export type SettingsChange = { [Group in keyof Settings]?: Partial<Settings[Group]> };

declare global {
  interface Window {
    /** Posto pelo Rust (`src-tauri/src/window.rs`). */
    startupSettings?: Settings;
  }
}

let current: Settings = window.startupSettings ?? DEFAULT_SETTINGS;
const watchers = new Set<() => void>();

/** As preferências em vigor. */
export function settings(): Settings {
  return current;
}

/** Chama `watcher` a cada mudança nas preferências. */
export function watchSettings(watcher: () => void): void {
  watchers.add(watcher);
}

/** O Rust disse como as preferências estão agora. */
export function receiveSettings(received: Settings): void {
  current = received;
  for (const watcher of watchers) watcher();
}

/** Muda as preferências: valem já, e o Rust as guarda. */
export async function changeSettings(change: SettingsChange): Promise<void> {
  receiveSettings(merged(current, change));
  try {
    await updateSettings(change);
  } catch (error) {
    toast(
      "warning",
      `A preferência não pôde ser guardada e vale só até o Violeta fechar. ${toFailure(error).message}`,
    );
  }
}

/** As preferências com `change` por cima. */
export function merged(settings: Settings, change: SettingsChange): Settings {
  return {
    appearance: { ...settings.appearance, ...change.appearance },
    reading: { ...settings.reading, ...change.reading },
    attachments: { ...settings.attachments, ...change.attachments },
    annotation: { ...settings.annotation, ...change.annotation },
    forms: { ...settings.forms, ...change.forms },
    privacy: { ...settings.privacy, ...change.privacy },
    links: { ...settings.links, ...change.links },
    updates: { ...settings.updates, ...change.updates },
  };
}
