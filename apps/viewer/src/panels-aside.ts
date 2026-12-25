// Os painéis que saem da frente enquanto a página precisa da tela — cheia ou dividida — e depois
// voltam como estavam. Uma coisa pode acontecer dentro da outra, e terminar antes dela. O painel
// que a pessoa abre ou fecha no meio disso fica como ela o deixou.

export interface Panels {
  sidebarOpen: boolean;
  drawerOpen: boolean;
}

export type Occasion = "divided" | "immersive";

export class PanelsAside {
  /** Como os painéis estavam antes de cada ocasião em curso, da mais antiga para a mais nova. */
  private before: Array<{ occasion: Occasion; panels: Panels }> = [];

  /** Como eles ficam quando tudo terminar; `null` se nada os tirou da frente. */
  get kept(): Panels | null {
    return this.before[0]?.panels ?? null;
  }

  during(occasion: Occasion): boolean {
    return this.before.some((entry) => entry.occasion === occasion);
  }

  start(occasion: Occasion, { sidebarOpen, drawerOpen }: Panels): void {
    this.before.push({ occasion, panels: { sidebarOpen, drawerOpen } });
  }

  /** Como os painéis ficam agora; `null` se outra ocasião, que segue em curso, é quem o diz. */
  end(occasion: Occasion): Panels | null {
    const place = this.before.findIndex((entry) => entry.occasion === occasion);
    const [ended] = place < 0 ? [] : this.before.splice(place, 1);
    const later = this.before[place];
    if (!ended || !later) return ended?.panels ?? null;
    later.panels = ended.panels;
    return null;
  }

  /** A pessoa mexeu num painel: é assim que ele fica, também depois. */
  choose(change: Partial<Panels>): void {
    for (const { panels } of this.before) Object.assign(panels, change);
  }

  /** Continua as ocasiões de `other`, que é a aba de que esta toma o lugar. */
  continueFrom(other: PanelsAside): void {
    this.before = other.before.map(({ occasion, panels }) => ({ occasion, panels: { ...panels } }));
  }
}
