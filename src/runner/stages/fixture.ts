// The loop from Start to the merge on a made-up GitHub, for the tests of the stages that Dawnshift
// does by itself. The agents before them are functions, and what they commit is taken at once.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, vi } from "vitest";
import { clock } from "../../core/clock.ts";
import type { Stage } from "../../core/contract.ts";
import { type Db, openDb, write } from "../../core/db/open.ts";
import { type Run, readRun } from "../../core/runs.ts";
import { databasePath } from "../../core/settings.ts";
import { Engine, type StageRunner, type Stages } from "../loop/engine.ts";
import type { Outcome } from "../loop/machine.ts";
import {
  CI,
  type GitHub,
  MergeFixture,
  OWN,
  type Pull,
  runOf,
  type Said,
  type WorkflowRun,
} from "../merge/fixture.ts";
import { withFreshCheckout } from "../projects/checkout.ts";
import { gitIn, item, put } from "../projects/fixture.ts";
import { branchOf } from "../workspace/folders.ts";
import { checksStage } from "./checks.ts";
import { mergeStage } from "./merge.ts";
import { publishStage } from "./publish.ts";
import { closeRun, type Publishing } from "./pull-request.ts";

const DRIVER = "hooks/sweap-merge.sh";
const HOUR = 3_600_000;
const PATIENCE = 60_000;
export const BRANCH = "dawnshift/F1.1-run-1";
export const CLAUDE_LOGIN = "sk-ant-oat01-the-real-one";
export const DONE = item("F1.1", { status: "done" });

/** A stage that does not end. */
export const waits: StageRunner = () => new Promise(() => {});

/** What an agent does in its clone, on the run's branch. */
export type Work = (repo: string) => unknown;
/** A fixer: what it does, and how its stage ends when that is not `done`. */
export type Fixer = { work?: Work; outcome?: Outcome };

export const commits =
  (files: Record<string, string>, message = "work"): Work =>
  (repo) => {
    put(repo, files);
    gitIn(repo, "add", "--all");
    gitIn(repo, "commit", "--quiet", "--allow-empty", "--message", message);
  };

/** Ways in which the owner changes the feature's file during a run. */
export const CHANGES: [string, (fixture: RunFixture) => unknown][] = [
  [
    "its status",
    (fixture) => fixture.commit(item("F1.1", { status: "deferred", premise: "too early" })),
  ],
  ["its status, to done", (fixture) => fixture.commit(DONE)],
  [
    "an acceptance line",
    (fixture) => {
      const [[path, text]] = Object.entries(item("F1.1")) as [[string, string]];
      fixture.commit({ [path]: text.replace("- it works", "- it works twice") });
    },
  ],
  ["an added depends_on", (fixture) => fixture.commit(item("F1.1", { depends_on: "[F1.2]" }))],
  [
    "its file is gone",
    (fixture) => {
      gitIn(fixture.origin, "rm", "--quiet", "roadmap/F1.1.md");
      fixture.commit(item("F1.2"));
    },
  ],
  [
    "its file is gone, and it was the only one",
    (fixture) => {
      gitIn(fixture.origin, "rm", "--quiet", "roadmap/F1.1.md");
      fixture.commit({});
    },
  ],
];

/** What the driver says in turn, the last line again and again. */
const SAYS = (words: string, ticks: string) => `
echo "$*" >> '${ticks}'
line=$(head -n 1 '${words}')
if [ "$(wc -l < '${words}')" -gt 1 ]; then sed -i.old 1d '${words}'; fi
case "$line" in
  merged*)
    head=$("$SWEAP_MERGE_GH" pr view "$2" | jq -r .headRefOid)
    "$SWEAP_MERGE_GH" pr merge "$2" --squash --match-head-commit "$head" >&2 || line="failed it did not merge" ;;
esac
echo "$line"
case "$line" in merged*) exit 0 ;; *) exit 1 ;; esac
`;

export class RunFixture extends MergeFixture {
  readonly db: Db;
  engine: Engine;
  /** What the builder commits, before the feature's file says that it is done. */
  build: Work = commits({ "src/a.ts": "one\n" });
  /** The fixers, in order. Without one, the stage waits. */
  readonly fixers: Fixer[] = [];
  #life = new AbortController();
  /** How far the runner's clock has been moved on. */
  #skipped = 0;
  readonly #timer: NodeJS.Timeout;
  /** What the engines so far have begun and is not over. */
  readonly #working = new Set<Promise<unknown>>();

  constructor() {
    super();
    const settings = { workDir: join(this.root, "work") };
    writeFileSync(join(this.dir, "settings.json"), JSON.stringify(settings));
    writeFileSync(join(this.dir, "claude-token"), `${CLAUDE_LOGIN}\n`);
    this.onGitHub((github) => {
      github.pulls = [];
      github.origin = this.origin;
      github.ahead = HOUR;
    });
    this.checks({ name: "test", conclusion: "success" });
    vi.spyOn(clock, "now").mockImplementation(() => Date.now() + this.#skipped);
    this.db = openDb(databasePath(this.dir), "normal");
    this.engine = this.#newEngine(this.#life.signal, {});
    this.#timer = setInterval(() => this.engine.look(), 20);
  }

  get parts(): Publishing {
    return { dir: this.dir, programs: this.programs, pause: 10 };
  }

  /** What a new runner on the same data folder has, until `life` ends as if it was killed. */
  #newEngine(life: AbortSignal, changes: Partial<Record<Stage, StageRunner>>): Engine {
    const { parts } = this;
    const lives =
      <A extends unknown[], T>(does: (...given: A) => Promise<T>) =>
      (...given: A): Promise<T> => {
        const work = does(...given).finally(() => this.#working.delete(work));
        this.#working.add(work);
        return new Promise((done, fail) => {
          work.then(
            (end) => life.aborted || done(end),
            (error) => life.aborted || fail(error),
          );
        });
      };
    const stages: Stages = {
      build: async (run, ctx) => {
        await this.agent(run, (repo) => {
          this.build(repo);
          commits(DONE)(repo);
        });
        ctx.save({ branch: branchOf(run) });
        return { kind: "done" };
      },
      review: async (run, ctx) => {
        ctx.save({ reviewed_sha: this.tip(run) });
        return { kind: "done" };
      },
      fix: async (run, ctx) => {
        const fixer = this.fixers.shift();
        if (!fixer) {
          await new Promise((resolve) => ctx.signal.addEventListener("abort", resolve));
          throw ctx.signal.reason;
        }
        if (fixer.work) await this.agent(run, fixer.work);
        return fixer.outcome ?? { kind: "done" };
      },
      publish: publishStage(parts),
      checks: checksStage(parts),
      merge: mergeStage(parts),
      ...changes,
    };
    const inThisLife =
      (stage: StageRunner): StageRunner =>
      (run, ctx) =>
        stage(run, {
          ...ctx,
          signal: AbortSignal.any([ctx.signal, life]),
          save: (columns) => {
            life.throwIfAborted();
            ctx.save(columns);
          },
          note: (...note) => {
            life.throwIfAborted();
            ctx.note(...note);
          },
        });
    const all = Object.entries(stages).map(([name, stage]) => {
      return [name, stage === waits ? stage : lives(inThisLife(stage))];
    });
    return new Engine(
      this.db,
      Object.fromEntries(all),
      async () => ({ id: "example", features: [this.feature()] }),
      async () => {},
      lives(closeRun(parts)),
    );
  }

  /** The runner is killed, and another one takes its place, with other stages if need be. */
  restart(changes: Partial<Record<Stage, StageRunner>> = {}): void {
    this.#life.abort(new Error("the runner was killed"));
    this.#life = new AbortController();
    this.engine = this.#newEngine(this.#life.signal, changes);
  }

  feature() {
    const body = readFileSync(join(this.origin, "roadmap/F1.1.md"), "utf8");
    return { id: "F1.1", title: "Drinks", group: "ready" as const, reason: null, body };
  }

  /** Lets an agent work, and takes its commits as they are. */
  async agent(run: Run, work: Work): Promise<void> {
    const { project } = this;
    const branch = branchOf(run);
    const repo = join(this.root, "agent");
    await withFreshCheckout(project, () => {
      if (!existsSync(repo)) {
        mkdirSync(repo);
        gitIn(repo, "init", "--quiet");
      }
      gitIn(repo, "fetch", "--quiet", project.checkout, "+refs/heads/*:refs/remotes/origin/*");
      const own = gitIn(repo, "for-each-ref", `refs/remotes/origin/${branch}`);
      gitIn(repo, "checkout", "--quiet", "-B", branch, `origin/${own ? branch : "main"}`);
      work(repo);
      const ref = `refs/heads/${branch}`;
      gitIn(project.checkout, "fetch", "--quiet", repo, `+${ref}:${ref}`);
    });
  }

  async start(expected: string): Promise<void> {
    const { id } = await this.engine.start("example", "F1.1");
    await this.reaches(expected, id);
  }

  /** Changes the row of run 1 as another runner would have left it. */
  set(changes: Partial<Run>): void {
    const columns = Object.keys(changes).map((name) => `${name} = @${name}`);
    write(this.db, () => {
      this.db.prepare(`UPDATE runs SET ${columns.join(", ")} WHERE id = 1`).run(changes);
    });
  }

  run(id = 1): Run {
    return readRun(this.db, id)?.run as Run;
  }

  events(id = 1) {
    return readRun(this.db, id)?.events ?? [];
  }

  kinds(id = 1) {
    return this.events(id).map(({ kind }) => kind);
  }

  /** Waits until the run is there, and fails at once when it is stuck or has failed before that. */
  async reaches(expected: string, id = 1): Promise<void> {
    const state = () => `${this.run(id).stage} ${this.run(id).status}`;
    const there = () =>
      state() === expected ||
      state().endsWith(expected) ||
      this.run(id).status === "stuck" ||
      this.run(id).resume_at !== null;
    await expect.poll(there, { timeout: PATIENCE }).toBe(true);
    const { reason } = this.run(id);
    expect(state(), `${reason} ${this.events(id).at(-1)?.detail}`).toContain(expected);
  }

  skip(time: number): void {
    this.#skipped += time;
  }

  tip(run = this.run()): string {
    return gitIn(this.project.checkout, "rev-parse", `refs/heads/${branchOf(run)}`);
  }

  /** The commit of a branch on GitHub, or an empty text. */
  onOrigin(branch = BRANCH): string {
    return gitIn(this.origin, "for-each-ref", "--format=%(objectname)", `refs/heads/${branch}`);
  }

  get pulls(): Pull[] {
    return this.github.pulls ?? [];
  }

  /** Someone opens a pull request from a repository that is not the project's. */
  fork(owner: string, changes: Partial<Pull> = {}): number {
    return this.#opens({
      by: owner === "{owner}" ? "owner" : owner,
      head: { ref: BRANCH, owner, repo: OWN + 1 },
      sha: gitIn(this.origin, "rev-parse", "main"),
      ...changes,
    });
  }

  /** A stranger opens a pull request from the run's own branch, which GitHub lets anyone do. */
  strangerOpens(base: string): number {
    return this.#opens({ base, head: { ref: BRANCH, owner: "{owner}", repo: OWN } });
  }

  #opens(pull: Pick<Pull, "head"> & Partial<Pull>): number {
    const number = 1 + Math.max(0, ...this.pulls.map(({ number }) => number));
    this.onGitHub(({ pulls }) => {
      pulls?.push({
        ...{ number, state: "open", merged_at: null, title: "Mine", by: "stranger" },
        ...{ base: "main", said: [], ...pull },
      });
    });
    return number;
  }

  /** The project gets a branch that is some commits behind the default branch. */
  release(): void {
    gitIn(this.origin, "branch", "production", "main");
    this.commit({ "owner.txt": "not released\n" });
  }

  /** The one workflow of the project ends so, for each commit from now on. */
  checks(...jobs: Parameters<typeof runOf>[1][]): WorkflowRun {
    const run = { ...runOf(CI, ...jobs), head_sha: "*" };
    this.onGitHub((github: GitHub) => {
      github.runs = [run];
    });
    return run;
  }

  /** Someone writes about a pull request, so many seconds after the last push of run 1. */
  says(pull: number, by: string, after: number, body: string, as: Said["as"] = "comment"): void {
    const at = new Date((this.run().pushed_at ?? 0) + after * 1000).toISOString();
    this.onGitHub(({ pulls }) => {
      pulls?.find(({ number }) => number === pull)?.said.push({ as, by, at, body });
    });
  }

  readonly #words = join(this.root, "words");
  readonly #ticks = join(this.root, "ticks");

  /** The driver says these lines in turn, instead of looking for itself. */
  driverSays(...lines: string[]): void {
    writeFileSync(this.#words, `${lines.join("\n")}\n`);
    this.driver(SAYS(this.#words, this.#ticks));
  }

  /** The driver looks for itself again. */
  useDriver(): void {
    copyFileSync(resolve("vendor/sweap", DRIVER), join(this.sweap, DRIVER));
  }

  /** How many times the driver was asked, while it said what a test tells it. */
  get ticks(): number {
    if (!existsSync(this.#ticks)) return 0;
    return readFileSync(this.#ticks, "utf8").trim().split("\n").length;
  }

  /** Waits for so many more ticks. */
  async ticksMore(count: number): Promise<void> {
    const before = this.ticks;
    await expect
      .poll(() => this.ticks, { timeout: PATIENCE })
      .toBeGreaterThanOrEqual(before + count);
  }

  /** Waits until what the engines have begun is over. A stage that is `waits` does not count. */
  async idle(): Promise<void> {
    while (this.#working.size > 0) {
      await Promise.allSettled(this.#working);
      // The engine goes on with what it has heard.
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  async end(): Promise<void> {
    this.holdsAnswers = false;
    clearInterval(this.#timer);
    this.#life.abort(new Error("the test is over"));
    await this.idle();
    vi.restoreAllMocks();
    this.db.close();
    this.remove();
  }
}
