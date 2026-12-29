// Builds the app from a copy of the project, for tests that change it or run beside each other.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/** A copy of what a build needs, in a new folder that the caller removes. */
export function copyProject(): string {
  const copy = realpathSync(mkdtempSync(join(tmpdir(), "dawnshift-build-")));
  for (const name of [
    "src",
    "public",
    "agents",
    "scripts",
    "vite.config.ts",
    "package.json",
    "tsconfig.json",
  ]) {
    cpSync(name, join(copy, name), { recursive: true });
  }
  linkPackages(copy);
  return copy;
}

const PACKAGES = resolve(import.meta.dirname, "../node_modules");

/**
 * Gives a copy the packages of this project. Each is a link of its own, because a build writes in
 * `node_modules` as well, and two builds at a time must not get each other's files.
 */
export function linkPackages(copy: string): void {
  mkdirSync(join(copy, "node_modules"));
  for (const name of readdirSync(PACKAGES)) {
    // What builds have left there.
    if (name === ".nitro" || name.startsWith(".vite")) continue;
    symlinkSync(join(PACKAGES, name), join(copy, "node_modules", name));
  }
}

/** Lets a build in a copy read the commit, which the copy does not have. */
export function gitEnv(): { GIT_DIR: string } {
  const gitDir = execFileSync("git", ["rev-parse", "--absolute-git-dir"], { encoding: "utf8" });
  return { GIT_DIR: gitDir.trim() };
}

export function build(copy: string): { status: number | null; output: string } {
  const { status, stdout, stderr } = spawnSync(resolve("node_modules/.bin/vite"), ["build"], {
    cwd: copy,
    encoding: "utf8",
    env: { ...process.env, ...gitEnv(), NODE_ENV: "production" },
  });
  return { status, output: stdout + stderr };
}
