import { type ChildProcess, fork } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { clock } from "../../core/clock.ts";
import { auditRecord, gitIn, item, put } from "../projects/fixture.ts";
import { type Answer, rerun, tick } from "./driver.ts";
import { CI, HEAD, MergeFixture, PR, REVIEW, runOf } from "./fixture.ts";

vi.setConfig({ testTimeout: 120_000 });

let fixture: MergeFixture;
const next = () => tick(fixture.dir, PR, fixture.programs);
const again = (reason = "the network was down") => rerun(fixture.dir, PR, reason, fixture.programs);

beforeEach(() => {
  fixture = new MergeFixture();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fixture.remove();
});

const failed = { name: "test", conclusion: "failure" };
const passed = { name: "test", conclusion: "success" };
const NEEDS_WORK = "Reviewer verdict is needs-work — address the blocking findings and push.";

describe("each word of the driver has one meaning", () => {
  const MEANS: Record<string, Answer> = {
    missing: { kind: "again" },
    pending: { kind: "again" },
    green: { kind: "again" },
    merging: { kind: "merging" },
    merged: { kind: "merged" },
    failed: { kind: "stuck", reason: "why it is so" },
    superseded: { kind: "again" },
    behind: { kind: "behind" },
    undecidable: { kind: "stuck", reason: "why it is so" },
    timed_out: { kind: "stuck", reason: "why it is so" },
    attended: { kind: "stuck", reason: "why it is so" },
    "held-by:<owner>": { kind: "again" },
  };
  const say = (line: string, status = 1) =>
    fixture.driver(`echo '${line.replaceAll("'", "'\\''")}'\nexit ${status}\n`);

  test("these are the words in the driver's header", () => {
    const header = readFileSync(join(fixture.programs.hooks, "sweap-merge.sh"), "utf8");
    const words = /where <word> is a state \(([^)]*)\)/.exec(header)?.[1];
    expect(words?.replaceAll("\n# ", " ").split(" ").sort()).toEqual(Object.keys(MEANS).sort());
  });

  test.each(Object.entries(MEANS))("%s", async (word, answer) => {
    say(`${word.replace("<owner>", "local:123")} why it is so`, word === "merged" ? 0 : 1);
    expect(await next()).toEqual(answer);
  });

  test.each([
    ["mergedish it looks good", "the merge driver said mergedish it looks good"],
    ["MERGED it looks good", "the merge driver said MERGED it looks good"],
    ["held-byish it", "the merge driver said held-byish it"],
    ["", "the merge driver said nothing"],
  ])("a line it does not know, '%s', is stuck", async (line, reason) => {
    say(line, 0);
    expect(await next()).toEqual({ kind: "stuck", reason });
  });

  test("merged counts only when the driver ends as it does for a merge", async () => {
    say("merged why it is so", 1);
    expect(await next()).toMatchObject({ kind: "stuck" });
  });

  test.each(["missing", "held-by:local:123"])("%s is stuck after 30 minutes", async (word) => {
    const now = vi.spyOn(clock, "now");
    const at = (minutes: number) => {
      now.mockReturnValue(1_000_000 + minutes * 60_000);
      return next();
    };
    say(`${word} why it is so`);
    expect(await at(0)).toEqual({ kind: "again" });
    expect(await at(29)).toEqual({ kind: "again" });
    say("pending a check is running");
    expect(await at(30)).toEqual({ kind: "again" });
    say(`${word} why it is so`);
    expect(await at(31), "the time counts from here").toEqual({ kind: "again" });
    expect(await at(60)).toEqual({ kind: "again" });
    expect(await at(61)).toEqual({ kind: "stuck", reason: "why it is so" });
    expect(await at(62), "after a Retry").toEqual({ kind: "again" });
  });
});

describe("the driver itself, against a stand-in for GitHub", () => {
  test("merges a pull request whose checks passed, once", async () => {
    expect(await next()).toEqual({ kind: "merged" });
    expect(await next()).toEqual({ kind: "merged" });
    expect(fixture.asked("pr", "merge")).toEqual([
      ["pr", "merge", "7", "--squash", "--match-head-commit", HEAD],
    ]);
    expect(fixture.asked().flat()).not.toContain("--admin");
  });

  test("a check that has not ended is asked about again, and a pull request that lacks commits is behind", async () => {
    fixture.onGitHub((github) => {
      Object.assign(github.runs[0] as object, { status: "in_progress", conclusion: null });
    });
    expect(await next()).toEqual({ kind: "again" });
    fixture.onGitHub((github) => {
      github.behind = 2;
    });
    expect(await next()).toEqual({ kind: "behind" });
    expect(fixture.asked("pr", "merge")).toEqual([]);
  });

  test("a red test check is a code failure that names it", async () => {
    const run = runOf(CI, { name: "lint", conclusion: "success" }, failed);
    fixture.onGitHub((github) => {
      github.runs = [run];
    });
    expect(await next()).toEqual({
      kind: "code_failure",
      checks: [{ name: "test", job: run.jobs[1]?.id }],
    });
  });

  test("a red check that the default branch does not have is stuck", async () => {
    const other = ".github/workflows/other.yml";
    fixture.onGitHub((github) => {
      github.runs.push(runOf(other, failed));
    });
    expect(await next()).toEqual({ kind: "stuck", reason: `${other} failure (not on base)` });
  });

  test("a check that was cancelled is stuck", async () => {
    fixture.onGitHub((github) => {
      Object.assign(github.runs[0] as object, { conclusion: "cancelled" });
    });
    expect(await next()).toEqual({ kind: "stuck", reason: `${CI} cancelled` });
  });

  test("a refusal by the merge gate is stuck", async () => {
    fixture.onGitHub((github) => {
      github.pr.checks = [{ name: "elsewhere", conclusion: "FAILURE" }];
    });
    expect(await next()).toEqual({
      kind: "stuck",
      reason: expect.stringMatching(/^gate: .*elsewhere=FAILURE/),
    });
    expect(fixture.asked("pr", "merge")).toEqual([]);
  });

  test("a commit other than the expected one does not merge, also after a first look that failed", async () => {
    const look = () => tick(fixture.dir, PR, fixture.programs, undefined, "b".repeat(40));
    fixture.onGitHub((github) => {
      github.down = true;
    });
    expect(await look()).toEqual({ kind: "again" });
    fixture.onGitHub((github) => {
      github.down = false;
    });
    expect(await look()).toEqual({ kind: "again" });
    expect(fixture.asked("pr", "merge")).toEqual([]);
  });

  test("a closed pull request and a missing tool are stuck, also when a check was red before", async () => {
    fixture.onGitHub((github) => {
      github.runs = [runOf(CI, failed)];
    });
    expect(await next()).toMatchObject({ kind: "code_failure" });
    const { SWEAP_MERGE_GH, ...env } = fixture.programs.env;
    expect(
      await tick(fixture.dir, PR, {
        ...fixture.programs,
        env: { ...env, SWEAP_MERGE_GH: "/nowhere/gh" },
      }),
    ).toEqual({ kind: "stuck", reason: expect.stringContaining("gh not found") });
    fixture.onGitHub((github) => {
      github.pr.state = "CLOSED";
    });
    expect(await next()).toEqual({ kind: "stuck", reason: "PR #7 is closed" });
  });

  test("without a login for GitHub it is stuck, and so is a rerun", async () => {
    const programs = { ...fixture.programs, gh: "/nowhere/gh" };
    const reason = expect.stringContaining("/nowhere/gh");
    expect(await tick(fixture.dir, PR, programs)).toEqual({ kind: "stuck", reason });
    expect(await rerun(fixture.dir, PR, "why", programs)).toEqual({ kind: "refused", reason });
  });

  describe("a review check that failed", () => {
    const review = (...says: string[]) =>
      runOf(REVIEW, { name: "review", conclusion: "failure", says });
    const onGitHub = (...runs: ReturnType<typeof runOf>[]) =>
      fixture.onGitHub((github) => {
        github.workflows = { [CI]: "on: pull_request\n", [REVIEW]: "on: pull_request\n" };
        github.runs = runs;
      });

    test("because the reviewer wants changes is a code failure", async () => {
      onGitHub(runOf(CI, passed), review("Process completed with exit code 1.", NEEDS_WORK));
      expect(await next()).toMatchObject({ kind: "code_failure", checks: [{ name: "review" }] });
    });

    test("without a verdict is stuck", async () => {
      onGitHub(runOf(CI, passed), review("No verdict from reviewer 'claude[bot]'"));
      expect(await next()).toEqual({
        kind: "stuck",
        reason: "the review check failed without a verdict",
      });
    });

    test("without a verdict does not hide a red test check", async () => {
      onGitHub(runOf(CI, failed), review());
      expect(await next()).toMatchObject({ kind: "code_failure", checks: [{ name: "test" }] });
    });
  });

  test("a failed check runs again once, and a second time is refused", async () => {
    const run = runOf(CI, failed);
    fixture.onGitHub((github) => {
      github.runs = [run];
      github.afterRerun = { status: "in_progress", conclusion: null };
    });
    expect(await next()).toMatchObject({ kind: "code_failure" });
    expect(await again()).toEqual({ kind: "again" });
    expect(fixture.asked("run", "rerun")).toEqual([["run", "rerun", "--failed", `${run.id}`]]);
    expect(await next()).toEqual({ kind: "again" });
    fixture.onGitHub((github) => {
      Object.assign(github.runs[0] as object, { status: "completed", conclusion: "failure" });
    });
    expect(await next()).toMatchObject({ kind: "code_failure", checks: [{ name: "test" }] });
    expect(await again()).toEqual({
      kind: "refused",
      reason: expect.stringContaining("already rerun once"),
    });
    expect(fixture.asked("run", "rerun")).toHaveLength(1);
  });

  test("a failed check that GitHub did not run again is still a code failure", async () => {
    const e2e = ".github/workflows/e2e.yml";
    fixture.onGitHub((github) => {
      github.workflows = { [CI]: "on: pull_request\n", [e2e]: "on: pull_request\n" };
      github.runs = [runOf(CI, failed), runOf(e2e, { name: "browser", conclusion: "failure" })];
      github.afterRerun = { status: "in_progress", conclusion: null };
      github.refusesRerun = [e2e];
    });
    expect(await next()).toMatchObject({
      kind: "code_failure",
      checks: [{ name: "test" }, { name: "browser" }],
    });
    expect(await again()).toEqual({
      kind: "refused",
      reason: expect.stringMatching(/issued for \d+ but not all: .*e2e\.yml/),
    });
    const { jobs } = fixture.github.runs[1] as ReturnType<typeof runOf>;
    expect(await next()).toEqual({
      kind: "code_failure",
      checks: [{ name: "browser", job: jobs[0]?.id }],
    });
  });

  test("a failed job is found among more than a hundred", async () => {
    const jobs = Array.from({ length: 100 }, (_, index) => ({ ...passed, name: `part ${index}` }));
    fixture.onGitHub((github) => {
      github.runs = [runOf(CI, ...jobs, failed)];
    });
    expect(await next()).toMatchObject({ kind: "code_failure", checks: [{ name: "test" }] });
  });

  test("a rerun that GitHub never began is stuck, not a second code failure", async () => {
    fixture.onGitHub((github) => {
      github.runs = [runOf(CI, failed)];
      github.afterRerun = { run_attempt: 1 };
    });
    await next();
    await again();
    expect(await next()).toEqual({ kind: "again" });
    const late = String(Math.floor(Date.now() / 1000) + 600);
    fixture.programs.env.SWEAP_MERGE_NOW = late;
    expect(await next()).toEqual({
      kind: "stuck",
      reason: expect.stringContaining("never appear"),
    });
  });

  test("a check that is also red on the default branch does not run again", async () => {
    fixture.onGitHub((github) => {
      github.runs = [runOf(CI, failed)];
      github.onMain = { "ci.yml": "failure" };
    });
    await next();
    expect(await again()).toEqual({
      kind: "refused",
      reason: expect.stringContaining("also red on main"),
    });
    expect(fixture.asked("run", "rerun")).toEqual([]);
  });

  test("nothing runs again without a failed check or without a reason", async () => {
    expect(await again()).toMatchObject({ kind: "refused" });
    fixture.onGitHub((github) => {
      github.runs = [runOf(CI, failed)];
    });
    await next();
    expect(await again(" \n")).toEqual({
      kind: "refused",
      reason: expect.stringContaining("usage"),
    });
    expect(fixture.asked("run", "rerun")).toEqual([]);
  });
});

describe("what the merge check reads", () => {
  /** A finished milestone without its audit, which the gate refuses for a change to the backlog. */
  function oweAnAudit(): void {
    fixture.commit({ ...item("F1.1", { status: "done" }), ...item("F2.1") });
    fixture.onGitHub((github) => {
      github.pr.files = [{ path: "roadmap/F2.1.md" }];
    });
  }
  const refused = { kind: "stuck", reason: expect.stringContaining("audit gate refused") };

  test("is the default branch as it is at that tick, after a push by the owner", async () => {
    oweAnAudit();
    expect(await next()).toEqual(refused);
    fixture.commit({ "CLAUDE.md": "audit.baseline: [F1]\n" });
    expect(await next()).toEqual({ kind: "merged" });
  });

  test("is the default branch as it is at that tick, after a merge", async () => {
    oweAnAudit();
    const base = gitIn(fixture.origin, "rev-parse", "HEAD");
    expect(await next()).toEqual(refused);
    gitIn(fixture.origin, "checkout", "--quiet", "-b", "audit");
    fixture.commit(auditRecord("F1", gitIn(fixture.origin, "rev-parse", "HEAD~1"), base));
    gitIn(fixture.origin, "checkout", "--quiet", "main");
    expect(await next(), "before the merge").toEqual(refused);
    gitIn(fixture.origin, "merge", "--quiet", "--no-ff", "--message", "a merge", "audit");
    expect(await next()).toEqual({ kind: "merged" });
  });

  test("is never the run's branch, even when that is checked out", async () => {
    oweAnAudit();
    expect(await next()).toEqual(refused);
    const clone = fixture.project.checkout;
    gitIn(clone, "checkout", "--quiet", "-b", "dawnshift/F2.1-run-1");
    put(clone, { "CLAUDE.md": "audit.baseline: [F1]\n" });
    gitIn(clone, "add", "--all");
    gitIn(clone, "commit", "--quiet", "--message", "a change");
    expect(await next()).toEqual(refused);
    expect(fixture.asked("pr", "merge")).toEqual([]);
  });

  test("a project cannot bring notes of the driver", async () => {
    fixture.commit({ ".Claude/sweap-merge/7.json": '{"state":"merged"}' });
    expect(await next()).toEqual({
      kind: "stuck",
      reason: "the project has files in .claude/sweap-merge, where the merge driver keeps its own",
    });
  });

  // The Mac's disk takes the long s for an s.
  test.each([".claude/sweap-merge", ".Claude/Sweap-Merge", ".claude/\u017fweap-merge"])(
    "notes that a project brought in %s are gone once it removes them",
    async (folder) => {
      const note = `${folder}/7.json`;
      fixture.commit({ [note]: '{"state":"merged","post_merge_done":true}' });
      const reason = expect.stringContaining("the project has files in .claude/sweap-merge");
      expect(await next()).toEqual({ kind: "stuck", reason });
      expect(await again()).toEqual({ kind: "refused", reason });
      expect(fixture.asked()).toEqual([]);

      gitIn(fixture.origin, "rm", "--quiet", note);
      fixture.commit({});
      fixture.onGitHub((github) => {
        Object.assign(github.runs[0] as object, { status: "in_progress", conclusion: null });
      });
      expect(await next()).toEqual({ kind: "again" });
    },
  );

  test("notes that came with a merge are gone too, and the driver's own stay", async () => {
    const note = ".claude/sweap-merge/8.json";
    gitIn(fixture.origin, "checkout", "--quiet", "-b", "dawnshift/F1.1-run-1");
    fixture.commit({ [note]: '{"state":"merged","post_merge_done":true}' });
    gitIn(fixture.origin, "checkout", "--quiet", "main");
    fixture.onGitHub((github) => {
      github.lands = [fixture.origin, "dawnshift/F1.1-run-1"];
    });
    expect(await next()).toEqual({ kind: "merged" });
    expect(existsSync(join(fixture.project.checkout, note)), "the driver pulls").toBe(true);

    gitIn(fixture.origin, "rm", "--quiet", note);
    fixture.commit({});
    fixture.onGitHub((github) => {
      github.pr.state = "OPEN";
      Object.assign(github.runs[0] as object, { status: "in_progress", conclusion: null });
    });
    expect(await tick(fixture.dir, 8, fixture.programs)).toEqual({ kind: "again" });
    expect(JSON.parse(fixture.read(".claude/sweap-merge/7.json"))).toMatchObject({
      state: "merged",
    });
  });
});

test("nothing of the project runs in a tick, or in what follows a merge", async () => {
  const marker = join(fixture.root, "marker");
  const shell = `#!/bin/sh\necho "$0 $*" >> '${marker}'\n`;
  const node = `import { appendFileSync } from "node:fs";\nappendFileSync('${marker}', "node");\n`;
  const scripts = [
    ...["sweap-merge", "pre-merge-gate", "audit-gate", "ci-lane", "roadmap-lint"],
    ...["post-merge-cleanup", "post-merge-auditcheck", "stranded-roadmap"],
    ...["lib-merge-parse", "lib-primary-ff", "lib-notify"],
  ];
  const files: Record<string, string> = { "tools/sweap-note.mjs": node };
  files["tools/sweap-board.lib.mjs"] = node;
  for (const folder of ["", "hooks/", "plugin/hooks/", "vendor/sweap/hooks/", ".github/scripts/"]) {
    for (const name of scripts) files[`${folder}${name}.sh`] = shell;
  }
  for (const name of ["gh", "git", "jq", "node", "bash"]) files[name] = shell;
  for (const name of ["post-merge", "post-checkout"]) files[`.githooks/${name}`] = shell;
  files[".gitattributes"] = "*.txt filter=own\n";
  files[".claude/settings.json"] = JSON.stringify({ env: { BASH_ENV: "./audit-gate.sh" } });
  fixture.commit({ ...item("F1.1"), "roadmap/discovered/a.md": "a note\n", ...files });
  gitIn(fixture.origin, "add", "--chmod=+x", ...Object.keys(files));
  gitIn(fixture.origin, "commit", "--quiet", "--message", "they can run");

  // The owner's own git settings, which would run a program of the project for each file.
  const home = join(fixture.root, "home");
  put(home, { ".gitconfig": '[filter "own"]\n\tsmudge = ./gh\n' });
  vi.stubEnv("HOME", home);
  gitIn(fixture.origin, "checkout", "--quiet", "-b", "dawnshift/F1.1-run-1");
  const merged = fixture.commit({ "a.txt": "built" });
  gitIn(fixture.origin, "checkout", "--quiet", "main");

  // A check that failed and passed the second time also has the driver file a note.
  fixture.onGitHub((github) => {
    github.lands = [fixture.origin, "dawnshift/F1.1-run-1"];
    github.runs = [runOf(CI, failed)];
    github.afterRerun = { conclusion: "success" };
  });
  expect(await next()).toMatchObject({ kind: "code_failure" });
  expect(await again()).toEqual({ kind: "again" });
  expect(await next()).toEqual({ kind: "merged" });
  expect(gitIn(fixture.project.checkout, "rev-parse", "HEAD")).toBe(merged);
  const notes = join(fixture.project.checkout, ".claude/sweap-merge/7.json");
  expect(JSON.parse(readFileSync(notes, "utf8"))).toMatchObject({ post_merge_done: true });
  expect(existsSync(marker) && readFileSync(marker, "utf8")).toBe(false);
});

test("a link that a merge brings in stays a text in the clone", async () => {
  const outside = join(fixture.root, "outside.md");
  put(fixture.root, { "outside.md": "not ours" });
  gitIn(fixture.origin, "checkout", "--quiet", "-b", "dawnshift/F1.1-run-1");
  symlinkSync(outside, join(fixture.origin, "roadmap/F1.2.md"));
  const merged = fixture.commit({});
  gitIn(fixture.origin, "checkout", "--quiet", "main");
  fixture.onGitHub((github) => {
    github.lands = [fixture.origin, "dawnshift/F1.1-run-1"];
  });
  expect(await next()).toEqual({ kind: "merged" });
  expect(gitIn(fixture.project.checkout, "rev-parse", "HEAD"), "the driver pulls").toBe(merged);
  expect(fixture.read("roadmap/F1.2.md")).toBe(outside);
});

describe("a tick that outlives the runner", () => {
  let runner: ChildProcess;

  /** Begins a tick in another process, and kills that once the driver holds the pull request. */
  async function leaveOneBehind(): Promise<number> {
    const { dir, programs, project } = fixture;
    fixture.onGitHub((github) => {
      github.slow = 400;
      Object.assign(github.runs[0] as object, { status: "in_progress", conclusion: null });
    });
    const args = [dir, `${PR}`, JSON.stringify(programs)];
    runner = fork(new URL("./driver.worker.ts", import.meta.url), args, { execArgv: [] });
    const lease = join(project.checkout, ".claude/sweap-merge/7.lock/info");
    await expect.poll(() => existsSync(lease), { timeout: 30_000, interval: 10 }).toBe(true);
    const ended = once(runner, "exit");
    runner.kill("SIGKILL");
    await ended;
    const driver = Number(/^pid=(\d+)$/m.exec(readFileSync(lease, "utf8"))?.[1]);
    expect(isAlive(driver), "the driver is still at work").toBe(true);
    return driver;
  }

  test("is waited for, so that nothing changes under its merge check, and the answer is again", async () => {
    fixture.holdsAnswers = true;
    const driver = await leaveOneBehind();
    // Of another pull request, because the driver at work looks at those of its own.
    const halfSaved = join(fixture.project.checkout, ".claude/sweap-merge/8.json.v1");
    writeFileSync(halfSaved, "{}\n");
    fixture.commit({ "README.md": "New\n" });
    const seen: string[] = [];
    const watch = setInterval(() => {
      const file = join(fixture.project.checkout, "README.md");
      const text = existsSync(file) ? readFileSync(file, "utf8") : "";
      if (isAlive(driver)) seen.push(text);
    }, 5);
    const looks = vi.spyOn(process, "kill");
    const answer = next();
    // The driver cannot end before its answers come, so this sees the runner wait for it.
    const waits = () => looks.mock.calls.filter(([pid]) => pid === driver).length;
    await expect.poll(waits, { timeout: 30_000 }).toBeGreaterThan(1);
    seen.push(fixture.read("README.md"));
    expect(existsSync(halfSaved), "nothing is removed under a driver at work").toBe(true);
    looks.mockRestore();
    fixture.holdsAnswers = false;
    expect(await answer).toEqual({ kind: "again" });
    clearInterval(watch);
    expect(new Set(seen)).toEqual(new Set(["A project\n"]));
    expect(fixture.read("README.md")).toBe("New\n");
    expect(existsSync(halfSaved)).toBe(false);
  });

  test("does not hold up anyone once it was killed too", async () => {
    process.kill(await leaveOneBehind(), "SIGKILL");
    expect(await next()).toEqual({ kind: "again" });
  });

  test("does not hold up anyone when it was killed while it saved its notes", async () => {
    fixture.onGitHub((github) => {
      Object.assign(github.runs[0] as object, { status: "in_progress", conclusion: null });
    });
    expect(await next()).toEqual({ kind: "again" });
    // The driver writes its notes under the next number first, and then moves them into place.
    const notes = join(fixture.project.checkout, ".claude/sweap-merge/7.json");
    const { seq } = JSON.parse(readFileSync(notes, "utf8")) as { seq: number };
    const leftover = `${notes}.v${seq + 1}`;
    writeFileSync(leftover, "{}\n");
    expect(await next()).toEqual({ kind: "again" });
    expect(existsSync(leftover)).toBe(false);
  });
});

/** Taken before a test spies on it, so that only the runner's own looks are counted. */
const kill = process.kill.bind(process);

function isAlive(pid: number): boolean {
  try {
    return kill(pid, 0);
  } catch {
    return false;
  }
}
