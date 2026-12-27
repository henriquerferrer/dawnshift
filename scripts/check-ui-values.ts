// Fails when a screen or control holds a raw colour or an arbitrary Tailwind value, instead of a
// token from src/app/theme.css. Run by `just lint`, from the root of the project.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const THEME = "src/app/theme.css";
const FILES = /\.(css|html|svg|[cm]?[jt]sx?)$/;

const COLOUR =
  /(?<![\w&/])#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{3,4})\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/gi;

// What may stand before a utility: `hover:`, `data-[open=true]:`, `[&>svg]:`, `group-hover/row:`.
const VARIANTS = /^(?:(?:[\w@*/.-]|\[[^\]]*\])+:)+/;
// `p-[13px]`, `bg-ink/[37%]` and `[color:red]`. The closing bracket is not needed: a quote inside
// the value has already cut the class in two.
const ARBITRARY = /^!?(?:-?[a-z][\w./-]*[-/]\[|\[[a-z-]+:)/;
// A variant may hold a selector, but not a size of its own: `min-[901px]:`.
const RAW_VARIANT = /\[[^\]]*\d(?:px|r?em|ch|[sdl]?v[wh]|%)[^\]]*\](?:\/[\w-]+)?:/;

function rawValues(line: string): string[] {
  const classes = line
    .split(/[\s"'`]+/)
    .filter((word) => ARBITRARY.test(word.replace(VARIANTS, "")) || RAW_VARIANT.test(word));
  const colours = [...line.matchAll(COLOUR)].map(([colour]) => colour);
  return [
    ...classes,
    ...colours.filter((colour) => !classes.some((name) => name.includes(colour))),
  ];
}

let found = false;
for (const folder of ["src/app", "src/routes"]) {
  for (const name of readdirSync(folder, { recursive: true, encoding: "utf8" }).sort()) {
    const file = join(folder, name);
    if (file === THEME || !FILES.test(file)) continue;
    for (const [index, line] of readFileSync(file, "utf8").split("\n").entries()) {
      for (const value of rawValues(line)) {
        found = true;
        console.error(`${file}:${index + 1}: ${value} is a raw value; use a token from ${THEME}`);
      }
    }
  }
}
if (found) process.exitCode = 1;
