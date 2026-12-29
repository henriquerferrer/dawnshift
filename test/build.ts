// Builds the app from a copy of the project, for tests that change it or run beside each other.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/** A copy of what a build needs, in a new folder that the caller removes. */
export function copyProject(): string {
  const copy = realpathSync(mkdtempSync(join(tmpdir(), "dawnshift-build-")));
  for (const name of [
    "src",
    "public",
    "scripts",
    "vite.config.ts",
    "package.json",
    "tsconfig.json",
  ]) {
    cpSync(name, join(copy, name), { recursive: true });
  }
  symlinkSync(resolve("node_modules"), join(copy, "node_modules"));
  return copy;
}

export function build(copy: string): { status: number | null; output: string } {
  const gitDir = execFileSync("git", ["rev-parse", "--absolute-git-dir"], { encoding: "utf8" });
  const { status, stdout, stderr } = spawnSync(resolve("node_modules/.bin/vite"), ["build"], {
    cwd: copy,
    encoding: "utf8",
    env: { ...process.env, GIT_DIR: gitDir.trim(), NODE_ENV: "production" },
  });
  return { status, output: stdout + stderr };
}
