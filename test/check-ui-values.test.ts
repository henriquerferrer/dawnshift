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
  ["a token", '<p className="bg-panel p-4 -mt-1 bg-ink/40" />'],
  ["a variant with a selector", '<p className="data-[open=true]:p-4 [&>svg]:mt-1" />'],
  ["a character written by its number", "<p>It&#8217;s</p>"],
  ["a link to a part of a page", '<a href="/runs#add">Add</a>'],
  ["a regular expression", "const id = /^run-[0-9]+$/;"],
  ["a list index", "const last = runs[runs.length - 1];"],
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
