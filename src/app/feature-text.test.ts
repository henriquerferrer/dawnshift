import { expect, test } from "vitest";
import { blocksOf, partsOf } from "./feature-text.ts";

test("splits an item file's text into headings, items, text and code", () => {
  const text = `
# F1.1 — The title

First line
and its second.

## Spec
- **Surface:** a file, and
  its folder
  - below it
1. first
> quoted

\`\`\`sh
- not an item
\`\`\`
`;
  expect(blocksOf(text)).toEqual([
    { kind: "text", text: "First line and its second." },
    { kind: "heading", text: "Spec" },
    { kind: "item", text: "**Surface:** a file, and its folder" },
    { kind: "item", text: "below it" },
    { kind: "text", text: "1. first" },
    { kind: "text", text: "quoted" },
    { kind: "code", text: "- not an item" },
  ]);
});

test("a first heading that is no title stays, and so does code without an end", () => {
  expect(blocksOf("## Spec\r\n# Later\r\n```\r\nx")).toEqual([
    { kind: "heading", text: "Spec" },
    { kind: "heading", text: "Later" },
    { kind: "code", text: "x" },
  ]);
});

test("finds what is bold and what is code, and leaves other signs alone", () => {
  expect(partsOf("a **b `c`** d `**e**` 2 * 3 ** 4")).toEqual([
    { kind: "plain", text: "a " },
    { kind: "bold", text: "b `c`" },
    { kind: "plain", text: " d " },
    { kind: "code", text: "**e**" },
    { kind: "plain", text: " 2 * 3 ** 4" },
  ]);
  expect(partsOf("")).toEqual([]);
});
