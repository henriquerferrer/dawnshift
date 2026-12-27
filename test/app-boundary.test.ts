import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, expect, test } from "vitest";
import { forbiddenImports } from "./app-boundary.ts";

let copy: string | undefined;

afterEach(() => {
  if (copy) rmSync(copy, { recursive: true });
  copy = undefined;
});

function project(files: Record<string, string>): string {
  copy = mkdtempSync(join(tmpdir(), "dawnshift-boundary-"));
  for (const [name, text] of Object.entries({ "src/start.ts": "", ...files })) {
    mkdirSync(dirname(join(copy, name)), { recursive: true });
    writeFileSync(join(copy, name), text);
  }
  return copy;
}

test("the app neither imports the runner nor starts a process", () => {
  expect(forbiddenImports(resolve("."))).toEqual([]);
});

test.each<[string, Record<string, string>, string]>([
  [
    "a page that imports the runner",
    { "src/routes/a.tsx": 'import { x } from "../runner/x.ts";' },
    "src/routes/a.tsx > src/runner/x.ts",
  ],
  [
    "src/start.ts that imports the runner's types",
    { "src/start.ts": 'import type { X } from "./runner/x.ts";' },
    "src/start.ts > src/runner/x.ts",
  ],
  [
    "an app file that starts a process",
    { "src/app/a.ts": 'const x = await import("node:child_process");' },
    "src/app/a.ts > node:child_process",
  ],
  [
    "a core file, two steps away, that starts a process",
    {
      "src/app/a.ts": 'export * from "../core/b.ts";',
      "src/core/b.ts": 'export { c } from "./c.ts";',
      "src/core/c.ts": 'import { spawn } from "child_process";',
    },
    "src/app/a.ts > src/core/b.ts > src/core/c.ts > child_process",
  ],
  [
    "a core file that imports the runner",
    {
      "src/app/a.ts": 'import "../core/b.ts";',
      "src/core/b.ts": 'const x = () => import("../runner/x.ts");',
    },
    "src/app/a.ts > src/core/b.ts > src/runner/x.ts",
  ],
])("finds %s", (_, files, chain) => {
  expect(forbiddenImports(project(files))).toEqual([chain]);
});

test.each(["../core/b.js", "../core/b", "../core/b.mts"])("refuses to pass over %s", (name) => {
  const root = project({
    "src/app/a.ts": `import "${name}";`,
    "src/core/b.ts": 'import { spawn } from "node:child_process";',
  });
  expect(() => forbiddenImports(root)).toThrow(`imports ${name}, which cannot be followed`);
});

test("passes over a style sheet", () => {
  expect(forbiddenImports(project({ "src/app/a.ts": 'import "./a.css";' }))).toEqual([]);
});
