// A pergunta de antes de esquecer documentos: os marcadores que a pessoa fez vão junto, e isso
// não se desfaz.

import { ask } from "./dialogs";
import { countBookmarks } from "./ipc";

export interface Forgetting {
  /** O recente que sai; sem ele, saem todos. */
  recentId?: number;
  title: string;
  subtitle?: string;
  /** O que o botão diz que vai fazer. */
  action: string;
}

/** Se a pessoa aceita perder os marcadores; sem nenhum a perder, nem se pergunta. */
export async function confirmForgetting(forgetting: Forgetting): Promise<boolean> {
  const { recentId = null, title, action, subtitle = "Todos os documentos lembrados" } = forgetting;
  const lost = await countBookmarks(recentId);
  if (lost === 0) return true;
  const where = recentId === null ? "nos seus documentos" : "neste documento";
  const answer = await ask({
    title,
    subtitle,
    icon: "bookmark",
    text: [
      lost === 1
        ? `O marcador que você fez ${where} também é apagado.`
        : `Os ${lost} marcadores que você fez ${where} também são apagados.`,
      recentId === null ? "Os arquivos PDF não mudam." : "O arquivo PDF não muda.",
    ],
    choices: [{ label: action, value: "yes", primary: true }],
  });
  return answer === "yes";
}
