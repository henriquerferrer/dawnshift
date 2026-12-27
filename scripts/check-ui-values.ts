// Fails when a screen or control holds a raw colour or an arbitrary Tailwind value, instead of a
// token from src/app/theme.css. Run by `just lint`, from the root of the project.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const THEME = "src/app/theme.css";
const FILES = /\.(css|html|svg|[cm]?[jt]sx?)$/;

// Not the `#add` of a link to a part of a page or of `#add-button`, nor the `url(#id)` of an SVG.
// `color(` counts with a colour space after it: a function may have that name.
const COLOUR =
  /(?<![\w&/]|(?:href|hash)\s*[=:]\s*\{?\s*["'`]|url\(["']?)#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{3,4})(?![\w-])|\b(?:(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color-mix)\(|color\((?=\s*(?:from|srgb|display-p3|a98-rgb|prophoto-rgb|rec2020|xyz)[\w-]*\s))/gi;
// Never drawn, and `#123` there is an issue. Classes still count: Tailwind reads comments too.
// At the start of a line, where `/*` is not part of a text such as "src/*.ts".
const COMMENT = /^[^\S\n]*(?:\/\/.*|\{?\/\*[\s\S]*?\*\/)/gm;

// What may stand right before a class for Tailwind to see it, `}` of a template expression included.
const CLASS_START = /(?<=^|[\s"'`.>}])[^\s"'`.>}]/g;
// `p-[13px]`, `bg-ink/[37%]`, `[color:red]`, `p-(--x,13px)`, `text-(length:--x)` and `bg-ink/(--x)`.
const ARBITRARY = /^!?(?:-?[a-z@][\w./-]*[-/](?:\[|\((?:[^:]*:)?--)|\[(?:--[\w-]+|[a-z-]+):(?!$))/;
// A variant may hold a selector, but not a size of its own: `min-[901px]:`, `[@media(width>1in)]:`.
// Nor a value in round brackets, which is no selector: `min-(--x,901px):`.
const RAW_VARIANT =
  /(?:^|[@-])(?:min|max)-\[|^@\[|\[@.*\d(?:[a-z]|%)|\[.*\d(?:px|r?em|ch|[sdl]?v[wh]|%)|(?:^[^[]*[-@/]|\]\/)\(--/;

/**
 * Where the variant or utility that starts at `start` ends: at a `:`, a quote or a closing bracket
 * that is not inside brackets of its own, or at a space.
 */
function partEnd(line: string, start: number): number {
  let depth = 0;
  let quote = "";
  for (let at = start; at < line.length; at++) {
    const character = line.charAt(at);
    if (/\s/.test(character)) return at;
    if (character === "\\") at++;
    else if (quote) quote = character === quote ? "" : quote;
    else if (/["'`]/.test(character)) {
      if (depth === 0) return at;
      quote = character;
    } else if (/[[({]/.test(character)) depth++;
    else if (depth === 0 && /[\])}:]/.test(character)) return at;
    else if (/[\])}]/.test(character)) depth--;
  }
  return line.length;
}

/** The class that starts at `start`, if it holds an arbitrary value. */
function arbitraryClass(line: string, start: number): string | undefined {
  let from = start;
  let end = partEnd(line, from);
  let raw = false;
  // `hover:`, `data-[open=true]:`, `[&>svg]:` and `group-hover/row:` stand before the utility.
  while (line[end] === ":") {
    raw ||= RAW_VARIANT.test(line.slice(from, end));
    from = end + 1;
    end = partEnd(line, from);
  }
  raw ||= ARBITRARY.test(line.slice(from, end));
  return raw ? line.slice(start, end) : undefined;
}

/** The raw values of a line; `drawn` is the same line without its comments. */
function rawValues(line: string, drawn: string): string[] {
  const classes: string[] = [];
  let checked = 0;
  for (const { index } of line.matchAll(CLASS_START)) {
    const name = index < checked ? undefined : arbitraryClass(line, index);
    if (name === undefined) continue;
    classes.push(name);
    checked = index + name.length;
  }
  const colours = [...drawn.matchAll(COLOUR)].map(([colour]) => colour);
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
    const text = readFileSync(file, "utf8");
    const drawn = text.replace(COMMENT, (comment) => comment.replace(/./g, " ")).split("\n");
    for (const [index, line] of text.split("\n").entries()) {
      for (const value of rawValues(line, drawn[index] ?? "")) {
        found = true;
        console.error(`${file}:${index + 1}: ${value} is a raw value; use a token from ${THEME}`);
      }
    }
  }
}
if (found) process.exitCode = 1;
