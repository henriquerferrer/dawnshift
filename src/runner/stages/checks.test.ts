// Run 1 while GitHub checks its pull request, in the real loop. What comes before `publish` is made up.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { CI, OWN, REVIEW, runOf, type WorkflowRun } from "../merge/fixture.ts";
import { gitIn } from "../projects/fixture.ts";
import { BRANCH, CHANGES, commits, RunFixture, waits } from "./fixture.ts";

vi.setConfig({ testTimeout: 180_000, hookTimeout: 60_000 });

let fixture: RunFixture;
beforeEach(() => {
  fixture = new RunFixture();
});
afterEach(() => fixture.end());

const failed = { name: "test", conclusion: "failure" };
const passed = { name: "test", conclusion: "success" };
const PENDING = "pending a check is running";
/** The last findings of a check. */
const found = () =>
  fixture.events().findLast(({ kind, stage }) => kind === "findings" && stage !== "publish")
    ?.detail ?? "";
const prints = (run: WorkflowRun, log: string, index = 0) =>
  fixture.onGitHub((github) => {
    github.logs[run.jobs[index]?.id as number] = log;
  });
const time = "2026-12-29T01:46:06.3205072Z ";

describe("a check that failed", () => {
  test("goes to a fixer with the end of its log, and passes after the fix", async () => {
    const run = fixture.checks({ name: "lint", conclusion: "success" }, failed);
    const log = [
      ...Array.from({ length: 5000 }, (_, index) => `line ${index}`),
      "\u001b[31mexpected 1 to be 2\u001b[0m",
      "##[error]Process completed with exit code 1.",
      "Cleaning up",
    ];
    prints(run, log.map((line) => `${time}${line}`).join("\r\n"), 1);
    prints(run, "the log of lint", 0);
    await fixture.start("fix running");
    expect(found()).toContain("test");
    expect(found()).toContain(
      "\nline 4999\nexpected 1 to be 2\n##[error]Process completed with exit code 1.",
    );
    expect(found()).not.toContain("line 0\n");
    expect(found()).not.toContain("Cleaning up");
    expect(found()).not.toContain("lint");
    expect(found().length).toBeLessThan(25_000);

    fixture.checks(passed);
    fixture.fixers.push({ work: commits({ "src/a.ts": "two\n" }) });
    fixture.restart();
    await fixture.reaches("merged");
    expect(fixture.run()).toMatchObject({ fix_rounds: 1, reason: null });
    expect(gitIn(fixture.origin, "show", "main:src/a.ts")).toBe("two");
    expect(fixture.pulls).toHaveLength(1);
  });

  test("brings what the review bot wrote since the last push, and nobody else's words", async () => {
    fixture.driverSays(PENDING);
    await fixture.start("checks running");
    const pull = fixture.run().pr_number as number;
    fixture.says(pull, "claude[bot]", 30, "FIRST the name is wrong");
    fixture.says(pull, "claude[bot]", 40, "SECOND at a line", "line");
    fixture.says(pull, "claude[bot]", 50, "THIRD as a review", "review");
    fixture.says(pull, "claude[bot]", -1, "OLD from before");
    fixture.says(pull, "claude[bot]", 0, "OLD from that second");
    // The runner's clock says that this was long after the push.
    fixture.says(pull, "claude[bot]", -600, "OLD by GitHub's clock", "review");
    for (const [by, as] of [
      ["stranger", "comment"],
      ["owner", "line"],
      ["claude", "review"],
      ["claude-bot", "comment"],
      ["", "comment"],
    ] as const) {
      fixture.says(pull, by, 60, `STRANGE from ${by}`, as);
    }
    for (let count = 0; count < 100; count++) fixture.says(pull, "stranger", 70, "STRANGE again");
    fixture.says(pull, "claude[bot]", 80, "LAST after a hundred others");
    fixture.onGitHub((github) => {
      const says = ["Reviewer verdict is needs-work — address the blocking findings and push."];
      const review = runOf(REVIEW, { name: "review", conclusion: "failure", says });
      github.workflows = { [CI]: "on: pull_request\n", [REVIEW]: "on: pull_request\n" };
      github.runs = [runOf(CI, passed), review].map((run) => ({ ...run, head_sha: "*" }));
    });
    fixture.useDriver();
    await fixture.reaches("fix running");
    const all = JSON.stringify(fixture.events());
    expect(all).not.toContain("STRANGE");
    expect(all).not.toContain("OLD");
    expect(found()).toMatch(/FIRST.*src\/a\.ts:3.*SECOND.*THIRD.*LAST/s);
  });

  test("does not bring the log of a run that a fork began", async () => {
    const run = { ...runOf(CI, failed), head_sha: "*", from: OWN + 1 };
    fixture.onGitHub((github) => {
      github.runs = [run];
    });
    prints(run, "STRANGE");
    await fixture.start("checks stuck");
    expect(fixture.run().reason).toContain("test");
    expect(JSON.stringify(fixture.events())).not.toContain("STRANGE");
  });

  test("is not looked for at a fork's pull request with the same branch name", async () => {
    const theirs = fixture.fork("stranger");
    fixture.driverSays(PENDING);
    await fixture.start("checks running");
    const later = fixture.fork("{owner}");
    fixture.says(theirs, "claude[bot]", 10, "STRANGE");
    fixture.says(later, "claude[bot]", 10, "STRANGE");
    fixture.checks(failed);
    fixture.useDriver();
    await fixture.reaches("fix running");
    expect(JSON.stringify(fixture.events())).not.toContain("STRANGE");
    const asked = fixture.asked().map((args) => args.join(" "));
    for (const number of [theirs, later]) {
      const about = new RegExp(`(pulls|issues|pr view|pr merge)[/ ]${number}\\b`);
      expect(asked.filter((line) => about.test(line))).toEqual([]);
    }
    expect(fixture.run().pr_number).toBe(theirs + 1);
  });
});

describe("a failed check with nothing to fix", () => {
  const nothing = { kind: "nothing_to_fix", reason: "the network was down" } as const;

  test("runs again once, passes and is merged, and the events have both results", async () => {
    const run = fixture.checks(failed);
    prints(run, "no network");
    fixture.fixers.push({ outcome: nothing });
    fixture.onGitHub((github) => {
      github.afterRerun = { conclusion: "success" };
    });
    await fixture.start("merged");
    expect(fixture.asked("run", "rerun")).toEqual([["run", "rerun", "--failed", `${run.id}`]]);
    const texts = fixture.events().map(({ kind, text }) => `${kind}: ${text}`);
    expect(texts.slice(-5)).toEqual([
      "findings: A check failed",
      "nothing_to_fix: Nothing to fix, so the check runs again",
      "note: The failed check is run again",
      "note: The check passed this time",
      "merged: Merged",
    ]);
    expect(found()).toContain("no network");
    const notes = JSON.parse(fixture.read(".claude/sweap-merge/1.json"));
    expect(notes.reruns).toMatchObject([{ reason: "the network was down" }]);
  });

  test("and fails again: the run is stuck, with the name of the check", async () => {
    fixture.checks(failed);
    fixture.fixers.push({ outcome: nothing });
    await fixture.start("checks stuck");
    expect(fixture.asked("run", "rerun")).toHaveLength(1);
    expect(fixture.run().reason).toContain("test failed again");
    expect(fixture.run().reason).toContain("the network was down");

    // Then the owner's Retry gives it to a fixer.
    fixture.engine.resume(1, "retry");
    await fixture.reaches("fix running");
    expect(fixture.asked("run", "rerun")).toHaveLength(1);
  });

  test("and may not run again: the run is stuck with the reason, and Retry asks once more", async () => {
    fixture.checks(failed);
    fixture.fixers.push({ outcome: nothing });
    fixture.onGitHub((github) => {
      github.onMain = { "ci.yml": "failure" };
      github.afterRerun = { conclusion: "success" };
    });
    await fixture.start("checks stuck");
    expect(fixture.run().reason).toContain("also red on main");
    expect(fixture.asked("run", "rerun")).toEqual([]);
    fixture.onGitHub((github) => {
      github.onMain = {};
    });
    fixture.engine.resume(1, "retry");
    await fixture.reaches("merged");
    expect(fixture.asked("run", "rerun")).toHaveLength(1);
  });

  test("goes on when the runner was killed right after it asked for that", async () => {
    fixture.checks(failed);
    fixture.fixers.push({ outcome: nothing });
    fixture.onGitHub((github) => {
      github.afterRerun = { status: "in_progress", conclusion: null };
    });
    await fixture.engine.start("example", "F1.1");
    // Not when it is asked: GitHub would then save its answer over what is changed below.
    const attempt = () => fixture.github.runs[0]?.run_attempt;
    await expect.poll(attempt, { timeout: 60_000 }).toBe(2);
    fixture.restart();
    fixture.onGitHub((github) => {
      Object.assign(github.runs[0] ?? {}, { status: "completed", conclusion: "success" });
    });
    await fixture.reaches("merged");
    expect(fixture.asked("run", "rerun")).toHaveLength(1);
  });
});

/** Someone who may write to the project adds a commit to the run's branch. Returns that. */
function pushTheirs(): string {
  gitIn(fixture.origin, "checkout", "--quiet", BRANCH);
  const theirs = fixture.commit({ "src/a.ts": "theirs\n" });
  gitIn(fixture.origin, "checkout", "--quiet", "main");
  return theirs;
}

test("someone pushes while the driver looks for the first time: their commit does not merge", async () => {
  const main = gitIn(fixture.origin, "rev-parse", "main");
  fixture.holdsAnswers = "pr view";
  await fixture.start("checks running");
  const looks = () => fixture.asked("pr", "view").length;
  await expect.poll(looks, { timeout: 60_000 }).toBe(1);
  pushTheirs();
  fixture.holdsAnswers = false;
  await fixture.reaches("checks stuck");
  expect(fixture.run().reason).toContain("someone else pushed");
  expect(gitIn(fixture.origin, "rev-parse", "main")).toBe(main);
  expect(fixture.asked("pr", "merge")).toEqual([]);
});

describe("between two ticks", () => {
  beforeEach(async () => {
    fixture.driverSays(PENDING);
    await fixture.start("checks running");
    await fixture.ticksMore(2);
  });

  test.each(CHANGES)(
    "the feature changes, %s: the run is stuck and nothing merges",
    async (_, change) => {
      const main = () => gitIn(fixture.origin, "rev-parse", "main");
      change(fixture);
      const changed = main();
      fixture.driverSays(PENDING, "merged it is in");
      await fixture.reaches("checks stuck");
      expect(fixture.run().reason).toMatch(/changed after .*Stop .*new Start/s);
      expect(main()).toBe(changed);
      expect(fixture.pulls).toMatchObject([{ state: "open" }]);
    },
  );

  test("someone pushes to the branch: the run is stuck before the next tick, and Stop closes", async () => {
    // No tick is under way while they push.
    fixture.restart({ checks: waits });
    await fixture.idle();
    const { ticks } = fixture;
    const theirs = pushTheirs();
    fixture.restart();
    await fixture.reaches("checks stuck");
    expect(fixture.run().reason).toContain("someone else pushed");
    expect(fixture.ticks).toBe(ticks);
    fixture.engine.stop(1);
    await expect.poll(() => fixture.pulls[0]?.state, { timeout: 60_000 }).toBe("closed");
    expect(fixture.ticks).toBe(ticks);
    expect(fixture.onOrigin()).toBe(theirs);
    expect(fixture.run().status).toBe("stopped");
  });

  test("the pull request is closed on GitHub: the run is stuck", async () => {
    fixture.onGitHub(({ pulls }) => Object.assign(pulls?.[0] ?? {}, { state: "closed" }));
    await fixture.reaches("checks stuck");
    expect(fixture.run().reason).toContain("closed");
  });

  test("GitHub shows an older commit on the pull request for a while: no tick until it does not", async () => {
    fixture.onGitHub(({ pulls }) => {
      Object.assign(pulls?.[0] ?? {}, { sha: gitIn(fixture.origin, "rev-parse", "main") });
    });
    const seen = () => fixture.asked("api").filter((args) => args[1]?.includes("pulls?")).length;
    const before = seen();
    await expect.poll(seen, { timeout: 60_000 }).toBeGreaterThan(before + 1);
    const { ticks } = fixture;
    await expect.poll(seen, { timeout: 60_000 }).toBeGreaterThan(before + 3);
    expect(fixture.ticks).toBe(ticks);
    fixture.onGitHub(({ pulls }) => {
      delete pulls?.[0]?.sha;
    });
    await fixture.ticksMore(1);
    expect(fixture.run().status).toBe("running");
  });
});

describe("someone else opens a pull request from the run's own branch", () => {
  const production = () => gitIn(fixture.origin, "rev-parse", "production");
  let released: string;
  beforeEach(async () => {
    fixture.release();
    released = production();
    fixture.driverSays(PENDING);
    await fixture.start("checks running");
  });

  test("into another branch: only Dawnshift's own is merged", async () => {
    const theirs = fixture.strangerOpens("production");
    fixture.useDriver();
    await fixture.reaches("merged");
    expect(fixture.asked("pr", "merge").map((args) => args[2])).toEqual(["1"]);
    expect(production()).toBe(released);
    expect(gitIn(fixture.origin, "show", "main:src/a.ts")).toBe("one");
    expect(fixture.pulls).toMatchObject([
      { number: 1, state: "closed", merged_at: expect.any(String) },
      { number: theirs, state: "open", said: [] },
    ]);
    expect(fixture.run()).toMatchObject({ pr_number: 1, reason: null });
  });

  test("a check that fails goes to a fixer without its log, which can have their words", async () => {
    const theirs = fixture.strangerOpens("production");
    fixture.says(theirs, "claude[bot]", 10, "STRANGE");
    prints(fixture.checks(failed), "STRANGE title");
    fixture.useDriver();
    await fixture.reaches("fix running");
    expect(found()).toContain("The check test failed on GitHub");
    expect(JSON.stringify(fixture.events())).not.toContain("STRANGE");
  });
});

describe("Dawnshift's pull request is made to go into another branch", () => {
  const retarget = () =>
    fixture.onGitHub(({ pulls }) => Object.assign(pulls?.[0] ?? {}, { base: "production" }));
  const production = () => gitIn(fixture.origin, "rev-parse", "production");

  test("between two ticks: the run is stuck and nothing merges", async () => {
    fixture.release();
    const released = production();
    fixture.driverSays(PENDING);
    await fixture.start("checks running");
    await fixture.ticksMore(1);
    fixture.restart({ checks: waits });
    await fixture.idle();
    retarget();
    fixture.useDriver();
    fixture.restart();
    await fixture.reaches("checks stuck");
    expect(fixture.run().reason).toMatch(/#1.*another branch/s);
    expect(fixture.asked("pr", "merge")).toEqual([]);
    expect(production()).toBe(released);
  });

  test("while a check is run again: it is looked at once more before the next tick", async () => {
    fixture.release();
    const released = production();
    fixture.checks(failed);
    fixture.fixers.push({ outcome: { kind: "nothing_to_fix", reason: "the network was down" } });
    fixture.onGitHub((github) => {
      github.afterRerun = { conclusion: "success" };
    });
    fixture.holdsAnswers = "run rerun";
    await fixture.start("checks running");
    const reruns = () => fixture.asked("run", "rerun").length;
    await expect.poll(reruns, { timeout: 60_000 }).toBe(1);
    retarget();
    fixture.holdsAnswers = false;
    await fixture.reaches("checks stuck");
    expect(fixture.asked("pr", "merge")).toEqual([]);
    expect(production()).toBe(released);
  });

  test("while the driver merges: the run does not count as merged", async () => {
    fixture.release();
    fixture.holdsAnswers = "pr merge";
    await fixture.start("checks running");
    const merges = () => fixture.asked("pr", "merge").length;
    await expect.poll(merges, { timeout: 60_000 }).toBe(1);
    retarget();
    fixture.holdsAnswers = false;
    await fixture.reaches("checks stuck");
    expect(fixture.run().reason).toMatch(/#1.*another branch/s);
  });
});

test("a merge that has begun has a stage of its own, which asks again until it is over", async () => {
  fixture.driverSays(PENDING, "merging it is on its way", "merging still", "merging still", "x");
  await fixture.start("merge stuck");
  expect(fixture.ticks).toBe(5);
  expect(fixture.run().reason).toBe("the merge driver said x");
  expect(fixture.kinds().filter((kind) => kind === "merging")).toHaveLength(1);
});
