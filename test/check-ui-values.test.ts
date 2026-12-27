import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";

let project: string;

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), "dawnshift-ui-values-"));
  write("src/app/theme.css", "@theme {\n  --color-ink: #0a0a0a;\n}\n");
  write("src/routes/index.tsx", 'export const a = <p className="text-ink">Fine</p>;\n');
});

afterEach(() => rmSync(project, { recursive: true }));

function write(file: string, text: string) {
  mkdirSync(dirname(join(project, file)), { recursive: true });
  writeFileSync(join(project, file), text);
}

function check(cwd: string) {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [resolve("scripts/check-ui-values.ts")],
    { cwd, encoding: "utf8" },
  );
  return { status, output: stdout + stderr };
}

test.each([
  ["a hex colour", '<path stroke="#1D4ED8" />', "#1D4ED8"],
  ["a short hex colour", 'const line = "1px solid #ccc";', "#ccc"],
  ["a hex colour with opacity", 'const shade = "#0a0a0a80";', "#0a0a0a80"],
  ["a colour function", 'const shade = "rgb(10 10 10)";', "rgb("],
  ["a colour in a wide colour space", 'const shade = "color(display-p3 1 0 0)";', "color("],
  ["a mixed colour", 'const shade = "color-mix(in srgb, red, blue)";', "color-mix("],
  ["a colour after a comment", '/* Red. */ const shade = "#fed";', "#fed"],
  ["a colour under a glob", 'const all = "src/*.ts"; const shade = "#fed"; // */', "#fed"],
  ["a rule for all elements", "* { color: #fed; }", "#fed"],
  ["an arbitrary colour", '<p className="mt-2 bg-[#fff]" />', "bg-[#fff]"],
  ["an arbitrary size", '<p className="p-[13px]" />', "p-[13px]"],
  ["an arbitrary size in a template", `const box = \`w-[\${width}px]\`;`, "w-[$"],
  ["a negative arbitrary size", '<p className="-mt-[3px]" />', "-mt-[3px]"],
  ["one behind a variant", '<p className="data-[open=true]:p-[13px]" />', "p-[13px]"],
  ["an important one", '<p className="!p-[13px]" />', "p-[13px]"],
  ["an arbitrary value with quotes", `<p className="before:content-['x']" />`, "content-["],
  ["an arbitrary opacity", '<p className="bg-ink/[37%]" />', "bg-ink/[37%]"],
  ["an arbitrary property", '<p className="[color:red]" />', "[color:red]"],
  ["an arbitrary breakpoint", '<p className="min-[901px]:p-4" />', "min-[901px]:p-4"],
  ["a breakpoint in points", '<p className="min-[600pt]:p-4" />', "min-[600pt]:p-4"],
  ["a breakpoint in a media query", '<p className="[@media(width>1in)]:p-4" />', "1in"],
  [
    "one behind a variant with nested brackets",
    '<p className="[&>[role=checkbox]]:translate-y-[2px]" />',
    "[&>[role=checkbox]]:translate-y-[2px]",
  ],
  [
    "one behind two variants, the second nested",
    '<p className="hover:[&_[data-x]]:mt-[19px]" />',
    "hover:[&_[data-x]]:mt-[19px]",
  ],
  ["one behind deeper brackets", '<p className="[&:not([a=[b]])]:p-[1px]" />', "p-[1px]"],
  ["one behind a variant with quotes", `<p className="data-[x='y']:p-[13px]" />`, "p-[13px]"],
  ["one behind a quoted bracket", `<p className="data-[x=']']:p-[13px]" />`, "p-[13px]"],
  [
    "one right after an expression",
    `const box = \`\${on ? "bg-panel " : ""}p-[13px]\`;`,
    " p-[13px] is",
  ],
  ["a colour right after an expression", `const box = \`\${on}text-[red]\`;`, " text-[red] is"],
  ["a property with a digit in its name", '<p className="[--gap2:3px]" />', "[--gap2:3px]"],
  ["a property with a capital in its name", '<p className="[--Gap:3px]" />', "[--Gap:3px]"],
  ["a colour next to a link", '<a href="#add" style={{ color: "#add" }} />', "#add"],
])("%s fails, naming the file and the line", (_, line, value) => {
  for (const file of ["src/app/deep/Thing.tsx", "src/routes/thing.tsx"]) {
    write(file, `// A first line.\n${line}\n`);
    const { status, output } = check(project);
    expect(output).toContain(`${file}:2: `);
    expect(output).toContain(value);
    expect(status).toBe(1);
    rmSync(join(project, file));
  }
});

test.each([
  "p-(--x,13px)",
  "bg-(--x,red)",
  "text-(length:--x,13px)",
  "text-(color:--x,crimson)",
  "bg-(--x)/[37%]",
  "bg-ink/(--x,37%)",
  "w-(--container-dialog)",
  "font-(family-name:--x)",
  "-mt-(--x)",
  "!p-(--x)",
])("%s fails, alone and after a variant, naming the file and the line", (name) => {
  for (const file of ["src/app/deep/Thing.tsx", "src/routes/thing.tsx"]) {
    for (const shown of [name, `hover:${name}`, `data-[open=true]:hover:${name}`]) {
      write(file, `// A first line.\n<p className="mt-2 ${shown} flex" />\n`);
      const { status, output } = check(project);
      expect(output).toContain(`${file}:2: ${shown} is a raw value`);
      expect(status).toBe(1);
    }
    rmSync(join(project, file));
  }
});

test.each([
  "min-(--x,901px):p-4",
  "@(--x,901px):p-4",
  "@max-(--x):p-4",
  "not-data-(--x):p-4",
  "group-data-[a=b]/(--x):p-4",
])("%s fails, its variant holds a value in round brackets", (name) => {
  write("src/app/Thing.tsx", `<p className="${name}" />\n`);
  const { status, output } = check(project);
  expect(output).toContain(`src/app/Thing.tsx:1: ${name} is a raw value`);
  expect(status).toBe(1);
});

test.each([
  ["a token", '<p className="bg-panel p-4 -mt-1 bg-ink/40" />'],
  ["a variant with a selector", '<p className="data-[open=true]:p-4 [&>svg]:mt-1" />'],
  ["a character written by its number", "<p>It&#8217;s</p>"],
  ["a link to a part of a page", '<a href="/runs#add">Add</a>'],
  ["a regular expression", "const id = /^run-[0-9]+$/;"],
  ["a link to a part of the same page", '<a href="#add">Add</a>'],
  ["the same link in an expression", '<a href={"#face"}>Face</a>'],
  ["a reference inside an SVG", '<path fill="url(#abc)" />'],
  ["an issue number in a comment", "  // See #123."],
  ["an issue number in a block comment", "/* See #1234. */"],
  ["an issue number in a comment between elements", "  {/* See #123. */}"],
  ["an issue number in a longer comment", "/**\n * See #123,\n * and #1234.\n */"],
  ["an id that starts like a colour", 'const add = document.querySelector("#add-button");'],
  ["the part of a page a link goes to", '<Link to="/runs" hash="#fed" />'],
  ["a call to a function named color", "const shade = color(stage, from);"],
  ["an index signature", "type Names = { [key: string]: string };"],
  ["a list index", "const last = runs[runs.length - 1];"],
  ["a function call", "const next = follow(--left, run.stage);"],
  ["a sum in round brackets", "const left = total - (--count);"],
  ["a token in a style", '<p style={{ width: "var(--container-dialog)" }} />'],
  ["a regular expression with a group", "const id = /^run-(\\d+)$/;"],
  ["an option in round brackets", "const flag = /^(--[a-z]+)$/;"],
  ["a variant with a selector in round brackets", '<p className="[&:not(:first-child)]:mt-1" />'],
])("%s passes", (_, line) => {
  write("src/app/Thing.tsx", `${line}\n`);
  expect(check(project)).toEqual({ status: 0, output: "" });
});

test("only src/app/theme.css may hold raw values", () => {
  expect(check(project)).toEqual({ status: 0, output: "" });
  for (const file of ["src/app/deep/theme.css", "src/routes/theme.css", "src/app/other.css"]) {
    write(file, "p { color: #0a0a0a; }\n");
    expect(check(project).output).toContain(`${file}:1: `);
    rmSync(join(project, file));
  }
});

test("a colour below a longer comment is reported on its own line", () => {
  write("src/app/Thing.tsx", '/*\n * See #123.\n */\nconst shade = "#fed";\n');
  expect(check(project).output).toMatch(/^src\/app\/Thing\.tsx:4: #fed is a raw value[^\n]*\n$/);
});

test("it reports each raw value, not just the first", () => {
  write("src/app/Thing.tsx", '<p className="p-[1px] m-[2px]" />\n<p className="p-[3px]" />\n');
  const { output } = check(project);
  expect(output.trim().split("\n")).toHaveLength(3);
});

test("the shipped code passes, and just lint runs the check", () => {
  expect(check(process.cwd())).toEqual({ status: 0, output: "" });
  const lint = spawnSync("just", ["--dry-run", "lint"], { encoding: "utf8" });
  expect(lint.stderr).toContain("scripts/check-ui-values.ts");
});
