import { describe, expect, it } from "vitest";

import { formattedNumber, numberText, parseNumber } from "./form-numbers";

describe("parseNumber", () => {
  it.each([
    ["1.234,56", 1234.56],
    ["1234,56", 1234.56],
    ["1.234", 1234],
    ["1.234.567", 1_234_567],
    ["1.234.567,8", 1_234_567.8],
    ["R$ 1.234,56", 1234.56],
    ["R$ -5,00", -5],
    ["-0,5", -0.5],
    ["−0,5", -0.5],
    ["(1.234,56)", -1234.56],
    [",75", 0.75],
    ["12,", 12],
    [" 1 234,56 ", 1234.56],
    ["1.234", 1234],
    // Sem três algarismos depois, o ponto só pode ser o dos decimais.
    ["1234.56", 1234.56],
    ["0.125", 0.125],
    ["12.5", 12.5],
    ["1,234.56", 1234.56],
    ["007", 7],
  ])("lê %s à brasileira", (text, value) => {
    expect(parseNumber(text, ".")).toBe(value);
  });

  it.each([
    "",
    "abc",
    "12a",
    "1.23.456",
    "1.234,56,7",
    "1,234.567,8",
    "12/05/2026",
    "1..2",
    "-",
    "1-2",
  ])("não arrisca um número para %j", (text) => {
    expect(parseNumber(text, ".")).toBeNull();
  });

  it("um separador só, com três algarismos depois, é o que o campo disser", () => {
    expect(parseNumber("1.234", ".")).toBe(1234);
    expect(parseNumber("1.234", ",")).toBe(1.234);
    expect(parseNumber("1.234", null)).toBe(1.234);
    expect(parseNumber("1,234", ".")).toBe(1.234);
    expect(parseNumber("1,234", ",")).toBe(1234);
    expect(parseNumber("1,234", null)).toBe(1.234);
  });
});

describe("numberText", () => {
  it("guarda o número com ponto, sem o resto da conta em binário", () => {
    expect(numberText(1234.56)).toBe("1234.56");
    expect(numberText(0.1 + 0.2)).toBe("0.3");
    expect(numberText(-0)).toBe("0");
    expect(numberText(Number.NaN)).toBe("");
    expect(numberText(1 / 0)).toBe("");
  });
});

describe("formattedNumber", () => {
  const REAIS = 'AFNumber_Format(2, 2, 0, 0, "R$ ", true);';

  it.each([
    ["1234.56", REAIS, "R$ 1.234,56"],
    ["0", REAIS, "R$ 0,00"],
    ["-80", REAIS, "-R$ 80,00"],
    ["-80", 'AFNumber_Format(2, 2, 3, 0, "R$ ", true);', "(R$ 80,00)"],
    ["-0.001", REAIS, "R$ 0,00"],
    ["1234567", 'AFNumber_Format(0, 2, 0, 0, "", true);', "1.234.567"],
    ["1234.5", 'AFNumber_Format(1, 3, 0, 0, " kg", false);', "1234,5 kg"],
    ["1234.5", 'AFNumber_Format(2, 0, 0, 0, "$", true)', "$1,234.50"],
    ["0.125", "AFPercent_Format(2, 2);", "12,50%"],
    ["1.2340", REAIS, "R$ 1,23"],
    ["1.0050", REAIS, "R$ 1,01"],
  ])("escreve %s como %s manda", (value, code, expected) => {
    expect(formattedNumber(value, [code])).toBe(expected);
  });

  it("não arrisca: valor que não é número, milhar duvidoso ou código que faz mais que formatar", () => {
    expect(formattedNumber("", [REAIS])).toBeNull();
    expect(formattedNumber("12 kg", [REAIS])).toBeNull();
    expect(formattedNumber("1.234", [REAIS]), "mil duzentos e trinta e quatro?").toBeNull();
    expect(formattedNumber("1.234", ['AFNumber_Format(3, 2, 0, 0, "", true);'])).toBe("1,234");
    expect(formattedNumber("5", [`${REAIS} event.value += "!";`])).toBeNull();
    expect(formattedNumber("5", ["event.value = 9;"])).toBeNull();
    expect(formattedNumber("5", undefined)).toBeNull();
    expect(formattedNumber(["5"], [REAIS])).toBeNull();
  });

  it("o tempo de ler o código cresce com o tamanho dele, e não com o quadrado", () => {
    const started = performance.now();
    expect(formattedNumber("5", [`AFPercent_Format(2, 2)${" ".repeat(200_000)}x`])).toBeNull();
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
