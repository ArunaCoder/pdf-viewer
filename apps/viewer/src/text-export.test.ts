import { expect, it } from "vitest";

import { textFile } from "./text-export";

it("o arquivo de texto leva a marca de UTF-8 e a quebra de linha do Windows", () => {
  const bytes = textFile("ação\nfim\r\numa\rduas");
  expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  expect(new TextDecoder().decode(bytes)).toBe("ação\r\nfim\r\numa\r\nduas");
});
