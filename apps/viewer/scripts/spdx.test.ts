import { expect, test } from "vitest";
import { allowsApacheAlone } from "./spdx.ts";

test("a licença que serve sozinha, nas formas em que as crates a escrevem", () => {
  for (const expression of [
    "Apache-2.0",
    "MIT OR Apache-2.0",
    "Apache-2.0 / MIT",
    "MIT/Apache-2.0",
    "Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT",
    "MIT AND BSD-3-Clause OR Apache-2.0",
  ]) {
    expect(allowsApacheAlone(expression), expression).toBe(true);
  }
  for (const expression of [
    "MIT",
    "Apache-2.0 AND MIT",
    "(MIT OR Apache-2.0) AND Unicode-3.0",
    "Apache-2.0 WITH LLVM-exception",
    "Apache-2.0 AND BSD-3-Clause OR MIT",
  ]) {
    expect(allowsApacheAlone(expression), expression).toBe(false);
  }
  expect(() => allowsApacheAlone("(MIT OR Apache-2.0")).toThrow();
});
