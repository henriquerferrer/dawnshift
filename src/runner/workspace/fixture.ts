// A project with a work folder, and a container that is only a process, for the tests in this folder.
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Run } from "../../core/runs.ts";
import { Fixture, gitIn, put } from "../projects/fixture.ts";
import type { Inside } from "./commits.ts";

export class WorkFixture extends Fixture {
  readonly work = join(this.root, "work");

  constructor() {
    super();
    this.settings({ workDir: this.work });
  }

  settings(settings: Record<string, unknown>): void {
    writeFileSync(join(this.dir, "settings.json"), JSON.stringify(settings));
  }

  /** A path in the folder of run 1. */
  in(...names: string[]): string {
    return join(this.work, "example/run-1", ...names);
  }

  /** Commits files as the builder of run 1. Returns the commit. */
  build(files: Record<string, string>): string {
    const repo = this.in("build/repo");
    put(repo, files);
    gitIn(repo, "add", "--all");
    gitIn(repo, "commit", "--quiet", "--message", "work");
    return gitIn(repo, "rev-parse", "HEAD");
  }

  /** Runs a command of run 1 in its folder, as a container would. `INSIDE` tells it that it is in one. */
  readonly inside: Inside = (_, { folder, args: [program, ...args] }) =>
    spawn(program, args, {
      cwd: this.in(folder),
      env: { PATH: process.env.PATH, HOME: this.in(folder, "home"), INSIDE: "yes" },
    });
}

export function aRun(changes: Partial<Run> = {}): Run {
  return {
    id: 1,
    project_id: "example",
    feature_id: "F1.1",
    feature_title: "Feature F1.1",
    feature_body: "",
    stage: "build",
    status: "running",
    attempts: 0,
    sent_back: 0,
    fix_rounds: 0,
    reviewed_sha: null,
    pushed_at: null,
    session_id: null,
    branch: null,
    workspace: null,
    pr_number: null,
    head_sha: null,
    resume_at: null,
    stop_requested: 0,
    reason: null,
    started_at: 1000,
    ended_at: null,
    ...changes,
  };
}

export const stopped = (run = aRun()): Run => ({ ...run, status: "stopped", ended_at: 2000 });
export const merged = (run = aRun()): Run => ({ ...run, status: "merged", ended_at: 2000 });
