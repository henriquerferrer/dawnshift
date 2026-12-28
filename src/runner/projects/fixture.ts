// A project with a history of its own, for the tests in this folder.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type Project, readProject } from "./project.ts";

/** Runs git as the owner of the repository in `folder`, whatever settings this computer has. */
export function gitIn(folder: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd: folder,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Owner",
      GIT_AUTHOR_EMAIL: "owner@example.com",
      GIT_COMMITTER_NAME: "Owner",
      GIT_COMMITTER_EMAIL: "owner@example.com",
    },
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

export function put(folder: string, files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), text);
  }
}

export class Fixture {
  readonly root = realpathSync(mkdtempSync(join(tmpdir(), "dawnshift-project-")));
  /** The data folder. */
  readonly dir = join(this.root, "data");
  /** The repository the project is fetched from. */
  readonly origin = join(this.root, "origin");
  readonly project: Project;

  constructor() {
    mkdirSync(this.dir);
    mkdirSync(this.origin);
    gitIn(this.origin, "init", "--quiet", "-b", "main");
    this.commit({ "README.md": "A project\n" });
    this.describe({});
    this.project = readProject(this.dir);
  }

  /** Writes `projects.json`. */
  describe(changes: Record<string, unknown>): void {
    const entry = {
      id: "example",
      name: "Example",
      repo: this.origin,
      defaultBranch: "main",
      checkout: "checkouts/example",
      allowedHosts: [],
      ...changes,
    };
    writeFileSync(join(this.dir, "projects.json"), JSON.stringify([entry]));
  }

  /** Saves the files on the project's default branch. Returns the commit. */
  commit(files: Record<string, string>): string {
    put(this.origin, files);
    gitIn(this.origin, "add", "--all");
    gitIn(this.origin, "commit", "--quiet", "--message", "a change");
    return gitIn(this.origin, "rev-parse", "HEAD");
  }

  read(name: string): string {
    return readFileSync(join(this.project.checkout, name), "utf8");
  }

  remove(): void {
    rmSync(this.root, { recursive: true });
  }
}

/** An item file that passes sweap's lint, unless `header` spoils it. */
export function item(id: string, header: Record<string, string> = {}): Record<string, string> {
  const keys = { id, title: `Feature ${id}`, status: "todo", depends_on: "[]", ...header };
  const lines = Object.entries(keys).map(([key, value]) => `${key}: ${value}`);
  const text = `---
${lines.join("\n")}
---

# ${id}

## Spec
- **Surface:** a file
- **Interfaces:** a function
- **Out of scope:** the rest

## Acceptance
- it works

## Hand-off
Do it.
`;
  return { [`roadmap/${id}.md`]: text };
}

/** A record of a clean audit, as sweap writes it, unless `header` spoils it. */
export function auditRecord(
  milestone: string,
  base: string,
  head: string,
  header: Record<string, string> = {},
): Record<string, string> {
  const keys = {
    sweap_format: "1",
    milestone,
    range_base: base,
    range_head: head,
    lens_mode: "default",
    lenses: "[correctness]",
    finders_reporting: "1",
    raw: "0",
    refuted: "0",
    confirmed: "0",
    workflow_run: "wf_example",
    journal_sha256: "0123abcd",
    ...header,
  };
  const lines = Object.entries(keys).map(([key, value]) => `${key}: ${value}`);
  return {
    [`roadmap/audits/${milestone}.md`]: `---
${lines.join("\n")}
---

# ${milestone} audit
`,
  };
}
