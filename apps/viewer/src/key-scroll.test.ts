import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { followKeyScroll } from "./key-scroll";

const DOWN = { x: 0, y: 700 };

/** Uma área de 800 px num documento de 5.000, em que `scrollTo` só anota aonde foi mandado. */
function scroller() {
  const container = document.createElement("div");
  const size = { scrollHeight: 5000, clientHeight: 800, scrollWidth: 900, clientWidth: 900 };
  for (const name of Object.keys(size) as (keyof typeof size)[]) {
    Object.defineProperty(container, name, { get: () => size[name] });
  }
  const place = { scrollTop: 1000 };
  Object.defineProperty(container, "scrollTop", { get: () => place.scrollTop });
  const scrollTo = vi.fn();
  Object.assign(container, { scrollTo });
  /** A tecla passa pela janela antes de chegar a quem rola. */
  const press = (by = DOWN) => {
    window.dispatchEvent(new Event("keydown"));
    followKeyScroll(container, by);
  };
  const stopAt = (scrollTop: number) => {
    place.scrollTop = scrollTop;
    container.dispatchEvent(new Event("scrollend"));
  };
  return { size, place, scrollTo, press, stopAt };
}

const to = (top: number) => expect.objectContaining({ top });
let reducedMotion = false;

beforeEach(() => {
  reducedMotion = false;
  vi.spyOn(window, "matchMedia").mockImplementation(
    () => ({ matches: reducedMotion }) as MediaQueryList,
  );
});

afterEach(() => vi.restoreAllMocks());

describe("rolagem por tecla", () => {
  it("a que chegou aonde ia fica como o navegador a deixou", () => {
    const { press, stopAt, scrollTo } = scroller();
    press();
    stopAt(1699);
    for (let held = 0; held < 4; held += 1) press();
    stopAt(4196);
    expect(scrollTo, "o arredondamento de cada passo não conta como falta").not.toHaveBeenCalled();
  });

  it("completa também o que só ficou um pouco antes", () => {
    const { press, stopAt, scrollTo } = scroller();
    press();
    stopAt(1500);
    expect(scrollTo).toHaveBeenCalledWith(to(1700));
  });

  it("a que o navegador abandonou parada é completada, uma vez só", () => {
    const { press, stopAt, scrollTo } = scroller();
    press();
    stopAt(1000);
    expect(scrollTo).toHaveBeenCalledWith({ left: 0, top: 1700, behavior: "smooth" });
    stopAt(1000);
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });

  it("a que chegou no fim da anterior soma-se a ela, e as da segurada também", () => {
    const { place, press, stopAt, scrollTo } = scroller();
    press();
    place.scrollTop = 1690;
    press();
    press({ x: 0, y: 40 });
    stopAt(1700);
    expect(scrollTo).toHaveBeenCalledWith(to(2440));
  });

  it("perto do fim do documento, completa o pouco que falta, e não guarda o que passa", () => {
    const { place, press, stopAt, scrollTo } = scroller();
    place.scrollTop = 4100;
    press();
    press();
    stopAt(4100);
    expect(scrollTo).toHaveBeenLastCalledWith(to(4200));
    press({ x: 0, y: -700 });
    stopAt(4100);
    expect(scrollTo).toHaveBeenLastCalledWith(to(3500));
  });

  it("um passo maior que o esperado é do navegador, e não volta atrás", () => {
    const { press, stopAt, scrollTo } = scroller();
    press({ x: 0, y: 40 });
    stopAt(1100);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("depois de um zoom ou de um salto, o destino anterior não vale", () => {
    const { size, press, stopAt, scrollTo } = scroller();
    press();
    size.scrollHeight = 6000;
    stopAt(1300);
    press();
    stopAt(3000);
    expect(scrollTo).not.toHaveBeenCalled();
    press();
    stopAt(3000);
    expect(scrollTo, "e a tecla seguinte parte de onde se chegou").toHaveBeenCalledWith(to(3700));
  });

  it("outro gesto no meio do caminho fica com a última palavra", () => {
    const { press, stopAt, scrollTo } = scroller();
    for (const gesture of ["pointerdown", "wheel", "keydown"]) {
      press();
      window.dispatchEvent(new Event(gesture));
      stopAt(1000);
    }
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("sem animação para quem a dispensou no sistema", () => {
    reducedMotion = true;
    const { press, stopAt, scrollTo } = scroller();
    press();
    stopAt(1000);
    expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ behavior: "instant" }));
  });
});
