// Rolar dois documentos juntos. Os dois guardam entre si a diferença que tinham quando se
// ligaram, contada em páginas: a 3 de um com a 5 do outro continua assim até desligar.
//
// Um conduz por vez, e só o que ele anda leva o outro. O que o levado anda — por ter sido levado,
// ou porque a janela mudou de tamanho — não volta a ninguém: não há laço nem tremor. Quem chega ao
// fim fica nele, e retoma a diferença quando o outro volta.

export interface ScrollPane {
  /** O lugar da rolagem, em páginas (`page-place.ts`); `null` com o documento fora da tela. */
  readonly place: number | null;
  /** Leva a rolagem a `place`, ou à ponta mais perto dele. */
  moveTo(place: number): void;
}

/** Menos que isto, em páginas, é arredondamento, e não movimento. */
const STILL = 1e-6;

export class LinkedScroll<Pane extends ScrollPane> {
  private panes: readonly [Pane, Pane] | null = null;
  /** Quantas páginas o segundo está à frente do primeiro. */
  private gap = 0;
  private leader: Pane | null = null;
  /** O lugar do que conduz, da última vez que andou. */
  private last = 0;
  /** O levado estava fora da tela quando o outro andou. */
  private owed = false;

  get on(): boolean {
    return this.panes !== null;
  }

  /** Liga os dois, com a diferença que há entre eles agora; `false` se um deles não aparece. */
  link(first: Pane, second: Pane): boolean {
    const { place: from } = first;
    const { place: to } = second;
    if (from === null || to === null) return false;
    this.panes = [first, second];
    this.gap = to - from;
    this.owed = false;
    this.leader = null;
    this.lead(first);
    return true;
  }

  unlink(): void {
    this.panes = null;
    this.leader = null;
  }

  /** Só valem estes dois: sem um deles, a ligação se desfaz. */
  keep(shown: readonly Pane[]): void {
    if (this.panes?.some((pane) => !shown.includes(pane))) this.unlink();
  }

  /** `next` é o mesmo documento que `old`, noutra aba. */
  replace(old: Pane, next: Pane): void {
    if (!this.panes) return;
    const [first, second] = this.panes;
    this.panes = [first === old ? next : first, second === old ? next : second];
    if (this.leader === old) this.leader = next;
  }

  /** A pessoa mexe em `pane`: daqui em diante é ele quem conduz. Trocar de um para o outro não
   * move nenhum dos dois. */
  lead(pane: Pane): void {
    if (pane === this.leader || !this.panes?.includes(pane)) return;
    this.leader = pane;
    this.last = pane.place ?? this.last;
  }

  /** `pane` andou; com `resized`, só porque a área dele mudou de tamanho. */
  moved(pane: Pane, resized = false): void {
    if (pane !== this.leader) return;
    const { place } = pane;
    if (place === null || Math.abs(place - this.last) < STILL) return;
    this.last = place;
    if (!resized) this.follow(place);
  }

  /** `pane` voltou à tela: se o outro andou enquanto isso, ele o alcança. */
  appeared(pane: Pane): void {
    if (!this.owed || pane === this.leader) return;
    const place = this.leader?.place ?? null;
    if (place !== null) this.follow(place);
  }

  private follow(place: number): void {
    if (!this.panes) return;
    const [first, second] = this.panes;
    const forward = this.leader === first;
    const follower = forward ? second : first;
    this.owed = follower.place === null;
    if (!this.owed) follower.moveTo(forward ? place + this.gap : place - this.gap);
  }
}
