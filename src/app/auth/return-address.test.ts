import { expect, test } from "vitest";
import { returnAddress } from "./return-address.ts";

const HERE = "https://mini.example.ts.net";

test.each([
  ["/runs/1", `${HERE}/runs/1`],
  ["/runs/1?tab=log#end", `${HERE}/runs/1?tab=log#end`],
  ["/", `${HERE}/`],
])("goes back to %s", (to, address) => {
  expect(returnAddress(to, HERE)).toBe(address);
});

test.each([
  undefined,
  "",
  "https://evil.example/runs/1",
  "//evil.example/runs/1",
  "/\\evil.example",
  "/\t/evil.example",
  "\\\\evil.example",
  "javascript:alert(1)",
  "https://mini.example.ts.net.evil.example/",
  "https://mini.example.ts.net@evil.example/",
  "/\\",
])("ignores %j and goes to the start", (to) => {
  expect(returnAddress(to, HERE)).toBe(`${HERE}/`);
});

test("an address that only looks like another site's stays on this one", () => {
  // Its path alone is `//evil.example`, which on its own would lead there.
  const address = returnAddress("/.//evil.example", HERE);
  expect(new URL(address, HERE).origin).toBe(HERE);
  expect(address.startsWith(HERE)).toBe(true);
});
