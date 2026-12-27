import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";

let copy: string;

beforeEach(() => {
  copy = realpathSync(mkdtempSync(join(tmpdir(), "dawnshift-build-")));
  for (const name of ["src", "vite.config.ts", "package.json", "tsconfig.json"]) {
    cpSync(name, join(copy, name), { recursive: true });
  }
  symlinkSync(resolve("node_modules"), join(copy, "node_modules"));
});

afterEach(() => rmSync(copy, { recursive: true }));

test("a build in which a page component imports the database fails", () => {
  writeFileSync(
    join(copy, "src/routes/index.tsx"),
    `import { createFileRoute } from "@tanstack/react-router";
import { openDb } from "../core/db/open.ts";

export const Route = createFileRoute("/")({ component: Home });

function Home() {
  return <button type="button" onClick={() => openDb("x", "normal")}>Dawnshift</button>;
}
`,
  );
  const gitDir = execFileSync("git", ["rev-parse", "--absolute-git-dir"], { encoding: "utf8" });
  const build = spawnSync(resolve("node_modules/.bin/vite"), ["build"], {
    cwd: copy,
    encoding: "utf8",
    env: { ...process.env, GIT_DIR: gitDir.trim(), NODE_ENV: "production" },
  });
  expect(build.stdout + build.stderr).toMatch(
    /Import denied in client environment[\s\S]*src\/core\/db\/[\s\S]*Importer: src\/routes\/index\.tsx/,
  );
  expect(build.status).not.toBe(0);
}, 120_000);
