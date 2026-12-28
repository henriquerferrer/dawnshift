import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

test("the surface contract names /waiting as the exemplar", () => {
  const contract = readFileSync("docs/ui/surface-contract.md", "utf8");
  expect(contract.match(/^\*\*Exemplar:\*\* .*$/m)?.[0]).toContain("`/waiting`");
  expect(contract).not.toContain("no exemplar yet");
});
