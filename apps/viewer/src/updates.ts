// A atualização do app: avisar que há versão nova, mostrar o que ela traz e, com o sim da
// pessoa, baixar e instalar. Quem fala com a rede e confere o instalador é o Rust
// (`src-tauri/src/updates.rs`); isto só existe quando ele diz que o app se atualiza.

import { ask } from "./dialogs";
import {
  checkUpdate,
  downloadUpdate,
  type TabsAfterUpdate,
  tabsAfterUpdate,
  toFailure,
  type UpdateInfo,
} from "./ipc";
import { toast, withProgress } from "./ui";

export interface UpdatesHost {
  /** Resolve o que está por salvar e, com tudo resolvido, fecha o app para instalar. */
  install(): Promise<void>;
}

export class Updates {
  /** A pergunta está na tela, ou a versão está sendo baixada. */
  private busy = false;

  constructor(private readonly host: UpdatesHost) {}

  /** A procura que ninguém pediu: só fala se houver o que dizer. */
  async checkQuietly(): Promise<void> {
    const update = await checkUpdate(true).catch(() => null);
    if (!update) return;
    toast(
      "info",
      `Saiu a versão ${update.version} do Violeta PDF.`,
      { label: "Ver e atualizar", run: () => void this.offer(update) },
      { refused: () => undefined },
    );
  }

  /** A procura que a pessoa pediu, que sempre tem resposta. */
  async checkNow(): Promise<void> {
    try {
      const update = await checkUpdate(false);
      if (update) void this.offer(update);
      else toast("success", "O Violeta PDF já está na versão mais nova.");
    } catch (error) {
      toast("error", toFailure(error).message);
    }
  }

  private async offer(update: UpdateInfo): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      if ((await this.confirm(update, await tabsAfterUpdate())) !== "update") return;
      await withProgress("Baixando a atualização…", downloadUpdate());
      await this.host.install();
    } catch (error) {
      toast("error", toFailure(error).message);
    } finally {
      this.busy = false;
    }
  }

  private confirm({ version, notes }: UpdateInfo, tabs: TabsAfterUpdate): Promise<"update" | null> {
    return ask({
      title: "Atualizar o Violeta PDF?",
      subtitle: `Versão ${version}`,
      icon: "download",
      text: [whatHappens(tabs), ...(notes.length > 0 ? ["O que mudou:", ...notes] : [])],
      choices: [{ label: "Atualizar", value: "update", primary: true }],
    });
  }
}

/** O que é das abas, dito antes: quem lê um documento que não volta precisa saber. */
function whatHappens({ returning, lost }: TabsAfterUpdate): string {
  const restart = "O programa fecha, instala a versão nova e abre de novo";
  if (returning === 0 && lost.length > 0) {
    return `${restart}, sem os documentos que estão abertos: eles fecham e não reabrem.`;
  }
  if (returning === 0) return `${restart}.`;
  if (lost.length === 0) return `${restart} com as suas abas.`;
  return `${restart} com as suas abas, menos estas, que não reabrem: ${lost.join(", ")}.`;
}
