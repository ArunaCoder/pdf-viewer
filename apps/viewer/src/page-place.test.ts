import { describe, expect, it } from "vitest";

import { offsetOf, placeAt, type Sheets, startOf } from "./page-place";

/** Fileiras de folhas, uma abaixo da outra, com `gap` antes de cada uma; cada fileira é a lista
 * das alturas das folhas dela, que ficam centradas. */
function stack(rows: number[][], gap = 20): Sheets {
  let top = gap;
  const spans = rows.flatMap((heights) => {
    const tallest = Math.max(...heights);
    const row = heights.map((height) => {
      const start = top + (tallest - height) / 2;
      return { start, end: start + height };
    });
    top += tallest + gap;
    return row;
  });
  return {
    count: spans.length,
    span: (index) => spans[index] ?? { start: Number.NaN, end: Number.NaN },
  };
}

const plain = stack([[100], [100], [100], [100]]);

describe("o lugar da rolagem em páginas", () => {
  it("conta a página e a altura dentro dela", () => {
    expect(placeAt(plain, 20)).toBe(0);
    expect(placeAt(plain, 80)).toBe(0.5);
    expect(placeAt(plain, 140)).toBe(1);
    expect(placeAt(plain, 440)).toBeCloseTo(3.6);
  });

  it("passa de uma página à outra sem saltar no espaço entre elas", () => {
    expect(placeAt(plain, 139)).toBeCloseTo(0.99, 1);
    expect(placeAt(plain, 125)).toBeCloseTo(0.875);
    const places = Array.from({ length: 480 }, (_, offset) => placeAt(plain, offset));
    const steps = places.slice(1).map((place, index) => place - (places[index] ?? 0));
    expect(Math.min(...steps), "descer sempre avança").toBeGreaterThan(0);
    expect(Math.max(...steps)).toBeLessThan(0.02);
  });

  it("antes da primeira folha é menos que zero, e volta ao mesmo ponto", () => {
    const place = placeAt(plain, 0);
    expect(place).toBeLessThan(0);
    expect(offsetOf(plain, place)).toBeCloseTo(0);
  });

  it("a ida e a volta dão no mesmo pixel, em folhas de qualquer tamanho", () => {
    for (const sheets of [plain, stack([[100], [250], [40]]), stack([[90, 90], [90, 40], [90]])]) {
      for (let offset = 0; offset < 420; offset += 7) {
        expect(offsetOf(sheets, placeAt(sheets, offset))).toBeCloseTo(offset, 6);
      }
    }
  });

  it("leva o lugar de um documento a outro, de folha e zoom diferentes", () => {
    const large = stack([[300], [300], [300], [300]]);
    expect(offsetOf(large, placeAt(plain, 200))).toBeCloseTo(large.span(1).start + 160);
  });

  it("as folhas lado a lado passam juntas", () => {
    const pairs = stack([
      [100, 100],
      [100, 100],
    ]);
    expect(placeAt(pairs, 20)).toBe(0);
    expect(placeAt(pairs, 80)).toBe(1);
    expect(placeAt(pairs, 140)).toBe(2);
    expect(offsetOf(pairs, 1), "a segunda folha está na mesma fileira da primeira").toBe(80);
  });

  it("folhas de alturas diferentes na mesma fileira contam como uma fileira só", () => {
    const mixed = stack([
      [40, 100],
      [100, 40],
    ]);
    expect(placeAt(mixed, 20)).toBe(0);
    expect(placeAt(mixed, 100)).toBeCloseTo(4 / 3);
    expect(placeAt(mixed, 140)).toBe(2);
  });

  it("além do fim, segue na medida da última folha", () => {
    expect(offsetOf(plain, 5)).toBe(plain.span(3).start + 200);
    expect(offsetOf(plain, -1)).toBeLessThan(0);
  });

  it("num documento longo, mede poucas páginas de cada vez", () => {
    let measured = 0;
    const long: Sheets = {
      count: 5000,
      span: (index) => {
        measured += 1;
        return { start: index * 120, end: index * 120 + 100 };
      },
    };
    expect(placeAt(long, 120 * 3210 + 60)).toBeCloseTo(3210.5);
    expect(measured).toBeLessThan(40);
  });
});

describe("o começo do documento", () => {
  it("é o alto da rolagem, com a folga, na folha que não cabe na vista e na que sobra", () => {
    expect(startOf(plain, 60)).toBe(0);
    expect(startOf(plain, 200)).toBe(0);
  });

  it("é a folha no meio da vista, quando ela só cabe inteira sem a folga", () => {
    expect(startOf(plain, 106)).toBe(17);
    expect(startOf(plain, 100)).toBe(20);
  });

  it("conta a fileira toda, quando as folhas ficam lado a lado", () => {
    expect(startOf(stack([[60, 100], [100]]), 104)).toBe(18);
  });
});
