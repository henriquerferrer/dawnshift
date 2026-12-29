// A project with a pull request on a made-up GitHub, for the tests in this folder.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Fixture, item, put } from "../projects/fixture.ts";
import type { Programs } from "./github.ts";

export const PR = 7;
export const HEAD = "a".repeat(40);
export const CI = ".github/workflows/ci.yml";
export const REVIEW = ".github/workflows/claude-review.yml";
const SWEAP = resolve("vendor/sweap");

export type Job = {
  id: number;
  name: string;
  conclusion: string | null;
  /** What GitHub shows beside the job. */
  says?: string[];
};
export type WorkflowRun = {
  id: number;
  path: string;
  head_sha: string;
  event: "pull_request";
  status: string;
  conclusion: string | null;
  run_attempt: number;
  created_at: string;
  run_started_at: string;
  jobs: Job[];
  /** The number of the repository it came from, when that is not the project's own. */
  from?: number;
};
/** The number of the project's own repository. */
export const OWN = 1;
/** What somebody wrote about a pull request: below it, as a review, or at a line. */
export type Said = { as: "comment" | "review" | "line"; by: string; at: string; body: string };
export type Pull = {
  number: number;
  state: "open" | "closed";
  merged_at: string | null;
  title: string;
  /** Who opened it. Dawnshift works as `owner`. */
  by: string;
  base: string;
  /** Where its branch is. `{owner}` is who has the project's own repository. */
  head: { ref: string; owner: string; repo: number | null };
  /** Its commit, when that is not the one its branch is at in `origin` now. */
  sha?: string;
  said: Said[];
};
export type GitHub = {
  pr: {
    state: "OPEN" | "CLOSED" | "MERGED";
    headRefOid: string;
    baseRefName: string;
    mergeStateStatus: string;
    checks: { name: string; conclusion: string }[];
    files: { path: string }[];
  };
  /** How many commits of the default branch the pull request lacks. */
  behind: number;
  workflows: Record<string, string>;
  runs: WorkflowRun[];
  /** How the newest run of a workflow on the default branch ended, when that is not `success`. */
  onMain: Record<string, string>;
  /** What becomes of a run that is run again. */
  afterRerun: Partial<WorkflowRun>;
  /** The workflows whose runs it does not run again. */
  refusesRerun: string[];
  /** The repository and the branch that a merge brings to the default branch there. */
  lands?: [string, string];
  /** The pull requests, for the tests that open them. The others use `pr`. */
  pulls?: Pull[];
  /** The folder of the project's own repository, where the pull requests have their branches. */
  origin?: string;
  /** How far its clock is ahead of the runner's, in milliseconds. */
  ahead: number;
  /** What a job printed, by its number. */
  logs: Record<string, string>;
  down: boolean;
  /** It answers questions that have this text in them with an error. */
  refuses?: string;
  /** How long each answer takes, in milliseconds. */
  slow: number;
  /** Dawnshift's account may only look at the project. */
  readOnly?: true;
};

let lastId = 100;

/** A run of a workflow on the pull request's head, which failed if one of its jobs did. */
export function runOf(path: string, ...jobs: Omit<Job, "id">[]): WorkflowRun {
  const now = new Date().toISOString();
  return {
    id: ++lastId,
    path,
    head_sha: HEAD,
    event: "pull_request",
    status: "completed",
    conclusion: jobs.some(({ conclusion }) => conclusion === "failure") ? "failure" : "success",
    run_attempt: 1,
    created_at: now,
    run_started_at: now,
    jobs: jobs.map((job) => ({ id: ++lastId, ...job })),
  };
}

export class MergeFixture extends Fixture {
  readonly #file = join(this.root, "github.json");
  /** The copied scripts, in a place where they take their `gh` and their waiting from a test. */
  readonly sweap = join(this.root, "sweap");
  readonly programs: Programs;

  constructor() {
    super();
    this.commit(item("F1.1"));
    cpSync(SWEAP, this.sweap, { recursive: true });
    const hooks = join(this.sweap, "hooks");
    writeFileSync(join(hooks, ".sweap-merge-test-seams"), "");
    const gh = join(this.root, "bin", "gh");
    mkdirSync(join(this.root, "bin"));
    const answer = fileURLToPath(new URL("./gh.worker.ts", import.meta.url));
    // The question for the login is answered here, because it comes before each other one.
    const script = `#!/bin/sh
if [ "$*" = "auth token" ] && [ "$HOME" != /var/empty ]; then
  echo '["auth","token"]' >> '${this.#file}.log'
  echo the-login
  exit
fi
exec '${process.execPath}' '${answer}' '${this.#file}' "$@"
`;
    writeFileSync(gh, script, { mode: 0o755 });
    // The scripts look for programs beside `gh` first. On a Mac they would show a real alert.
    writeFileSync(join(this.root, "bin", "osascript"), "#!/bin/sh\n", { mode: 0o755 });
    this.programs = {
      hooks,
      gh,
      // One look at GitHub for each tick, instead of waiting there.
      env: { SWEAP_MERGE_GH: gh, SWEAP_MERGE_MAX_ITER: "1", SWEAP_MERGE_GH_TIMEOUT: "60" },
    };
    this.github = {
      pr: {
        state: "OPEN",
        headRefOid: HEAD,
        baseRefName: "main",
        mergeStateStatus: "CLEAN",
        checks: [{ name: "test", conclusion: "SUCCESS" }],
        files: [{ path: "src/a.ts" }, { path: "roadmap/F1.1.md" }],
      },
      behind: 0,
      workflows: { [CI]: "on: pull_request\n" },
      runs: [runOf(CI, { name: "test", conclusion: "success" })],
      onMain: {},
      afterRerun: {},
      refusesRerun: [],
      ahead: 0,
      logs: {},
      down: false,
      slow: 0,
    };
  }

  get github(): GitHub {
    return JSON.parse(readFileSync(this.#file, "utf8"));
  }

  set github(github: GitHub) {
    writeFileSync(this.#file, JSON.stringify(github));
  }

  /** Changes what GitHub answers from now on. */
  onGitHub(change: (github: GitHub) => void): void {
    const github = this.github;
    change(github);
    this.github = github;
  }

  /**
   * Which questions GitHub does not answer until this is false again: those that have the text in
   * them, or with `true` each one but that for the login.
   */
  set holdsAnswers(holds: boolean | string) {
    if (holds === false) rmSync(`${this.#file}.hold`, { force: true });
    else writeFileSync(`${this.#file}.hold`, holds === true ? "" : holds);
  }

  /** What `gh` was asked so far. */
  asked(...command: string[]): string[][] {
    if (!existsSync(`${this.#file}.log`)) return [];
    const lines = readFileSync(`${this.#file}.log`, "utf8").trim().split("\n");
    const all: string[][] = lines.map((line) => JSON.parse(line));
    return all.filter((args) => command.every((word, index) => args[index] === word));
  }

  /** Puts a script in the place of the driver. */
  driver(script: string): void {
    put(this.sweap, { "hooks/sweap-merge.sh": script });
  }
}
