// The stages that agents work in, one after the other in the real loop. The agents are scripts, and
// their container is only a process.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { clock } from "../../core/clock.ts";
import type { Question } from "../../core/contract.ts";
import { type Db, openDb, write } from "../../core/db/open.ts";
import { answerQuestion } from "../../core/questions.ts";
import { type Run, readRun } from "../../core/runs.ts";
import { databasePath } from "../../core/settings.ts";
import { FakeRunner, type Script } from "../agents/fake.ts";
import type { AgentEvent, AgentRequest } from "../agents/runner.ts";
import { Engine, type StageRunner } from "../loop/engine.ts";
import { type Outcome, Stuck } from "../loop/machine.ts";
import { gitIn, item, put } from "../projects/fixture.ts";
import type { Command } from "../workspace/commits.ts";
import { WorkFixture } from "../workspace/fixture.ts";
import { buildStage } from "./build.ts";
import { fixStage } from "./fix.ts";
import type { BuildResult, FixResult, ReviewResult } from "./render.ts";
import { isReviewed, reviewStage } from "./review.ts";
import type { Parts } from "./work.ts";

vi.setConfig({ testTimeout: 60_000 });

const PATIENCE = 20_000;
const BRANCH = "dawnshift/F1.1-run-1";
let fixture: WorkFixture;
let db: Db;
let now: number;
let agents: FakeRunner;
let engine: Engine;
/** What the stages did in containers, in order: `check` or a command, with the role and the folder. */
let contained: string[];
/** The tries of this engine that have not ended. */
let working: Set<Promise<unknown>>;
/** The stages after the review end as the test tells them. */
let end: ((outcome: Outcome) => void) | undefined;
let parts: Parts;

beforeEach(() => {
  fixture = new WorkFixture();
  fixture.commit(item("F1.1"));
  db = openDb(databasePath(fixture.dir), "normal");
  now = 1_800_000_000_000;
  vi.spyOn(clock, "now").mockImplementation(() => now);
  contained = [];
  end = undefined;
});

afterEach(async () => {
  engine.stop(1);
  await Promise.allSettled(working);
  await new Promise((resolve) => setImmediate(resolve));
  vi.restoreAllMocks();
  db.close();
  fixture.remove();
});

/** What a new runner on the same data folder has. */
function newEngine(body = item("F1.1")["roadmap/F1.1.md"] as string): Engine {
  parts = {
    dir: fixture.dir,
    agents,
    check: async (_, role, folder) => {
      contained.push(`check ${role} ${folder}`);
    },
    inside: (run: Run, role, command: Command) => {
      contained.push(`git ${role} ${command.folder}`);
      return fixture.inside(run, command);
    },
  };
  working = new Set();
  const byAgents =
    (stage: (parts: Parts) => StageRunner): StageRunner =>
    (...given) => {
      const all = working;
      const work = stage(parts)(...given).finally(() => all.delete(work));
      all.add(work);
      return work;
    };
  const told: StageRunner = () =>
    new Promise((resolve) => {
      end = resolve;
    });
  return new Engine(
    db,
    {
      build: byAgents(buildStage),
      review: byAgents(reviewStage),
      fix: byAgents(fixStage),
      publish: told,
      checks: told,
      merge: told,
    },
    async () => ({
      id: "example",
      features: [{ id: "F1.1", title: "Drinks", group: "ready", reason: null, body }],
    }),
  );
}

async function start(scripts: Script[], header: Record<string, string> = {}): Promise<void> {
  const body = item("F1.1", header);
  DONE = item("F1.1", { ...header, status: "done" });
  if (Object.keys(header).length > 0) fixture.commit(body);
  agents = new FakeRunner(...scripts);
  engine = newEngine(body["roadmap/F1.1.md"]);
  await engine.start("example", "F1.1");
}

/** Another runner in the place of this one, whose agents play these scripts. */
function restart(...scripts: Script[]): void {
  agents = new FakeRunner(...scripts);
  engine = newEngine();
  engine.look();
}

const run = () => readRun(db, 1)?.run as Run;
const events = () => readRun(db, 1)?.events ?? [];
const state = () => `${run().stage} ${run().status}`;
/** Waits until the run is there, and fails at once when it is stuck before that. */
async function reaches(expected: string): Promise<void> {
  const there = () => state() === expected || run().status === "stuck" || run().resume_at !== null;
  await expect.poll(there, { timeout: PATIENCE }).toBe(true);
  expect(state(), `${run().reason} ${events().at(-1)?.detail}`).toBe(expected);
  // The stages that tests end are there a moment later.
  if (/^(publish|checks|merge) running/.test(expected)) await expect.poll(() => end).toBeDefined();
}
function ends(outcome: Outcome): void {
  const now = end;
  end = undefined;
  now?.(outcome);
}

const tip = () => gitIn(fixture.project.checkout, "rev-parse", BRANCH);
/** The feature's file with its status changed. */
let DONE: Record<string, string>;
let sessions = 0;
type Play = (request: AgentRequest) => Promise<readonly AgentEvent[]>;
/** Each agent has a session of its own, numbered as they come. */
const finished =
  (data: BuildResult | FixResult | ReviewResult): Play =>
  async () => [
    { kind: "session", id: `session-${++sessions}` },
    { kind: "finished", data },
  ];
const built: BuildResult = { summary: "THE BUILDER'S SUMMARY", tests: "red, green", notes: [] };
const fixed: FixResult = { summary: "Put right", dismissed: [], nothing_to_fix: null };

/** An agent that does something in its clone and then hands in a result. */
const does =
  (work: () => unknown, data: BuildResult | FixResult): Play =>
  async (request) => {
    work();
    return finished(data)(request);
  };
const builds = (files: Record<string, string> = {}): Script =>
  does(() => fixture.build({ "app.txt": "one\n", ...DONE, ...files }), built);
const fixes = (files: Record<string, string>, data = fixed): Script =>
  does(() => fixture.build(files), data);
const approves = (): Play => finished({ verdict: "approve", findings: [], advisory: [] });
const finds = (...findings: string[]): Script =>
  finished({ verdict: "needs-work", findings, advisory: [] });

const asked = (index: number) => agents.requests[index] as AgentRequest;
const roles = () => agents.requests.map(({ role }) => role);
/** What an agent is told before anything else. */
const brief = (index: number) => asked(index).brief?.("THE PROJECT'S RULES") ?? "";

test("build, a review with findings, a fix and a clean review end ready to publish", async () => {
  const twoLines = "app.txt:1: says one\nbut has to say two";
  await start([
    builds(),
    finds(twoLines, " app.txt:2: is missing\n"),
    fixes({ "app.txt": "two\n" }),
    approves(),
  ]);
  await reaches("publish running");

  expect(run()).toMatchObject({ fix_rounds: 1, reason: null, branch: BRANCH, sent_back: 0 });
  expect(run().workspace).toBe(fixture.in());
  expect(run().reviewed_sha).toBe(tip());
  expect(await isReviewed(fixture.dir, run())).toBe(true);
  expect(gitIn(fixture.project.checkout, "show", `${BRANCH}:app.txt`)).toBe("two");
  expect(events().map(({ stage, kind, text }) => [stage, kind, text])).toEqual([
    ["build", "started", "Started"],
    ["build", "note", "A builder starts on the feature"],
    ["build", "note", "The builder is done"],
    ["build", "done", "Built"],
    ["review", "note", "A reviewer looks at the work"],
    ["review", "findings", "The review found 2 problems"],
    ["fix", "note", "A fixer starts on what was found"],
    ["fix", "note", "The fixer is done"],
    ["fix", "done", "Fixed"],
    ["review", "note", "A reviewer looks at the work"],
    ["review", "done", "The review passed"],
  ]);
  expect(roles()).toEqual(["builder", "reviewer", "fixer", "reviewer"]);
  expect(run().session_id, "the fixer's, not the last reviewer's").toBe(`session-${sessions - 1}`);
  expect(brief(0)).toContain("THE PROJECT'S RULES");
  expect(brief(0)).toContain("- it works");
  // Each finding is one of its own to the fixer.
  expect(brief(2)).toMatch(
    /1\. app\.txt:1: says one\n +but has to say two\n2\. app\.txt:2: is miss/,
  );
  // Each stage has its container looked at before anything runs in it.
  expect(contained.filter((line) => line.startsWith("check"))).toEqual([
    "check builder build",
    "check reviewer review-1",
    "check fixer build",
    "check reviewer review-2",
  ]);
  expect(contained[0]).toBe("check builder build");
  expect(contained.indexOf("check reviewer review-1")).toBeLessThan(
    contained.indexOf("git reviewer review-1"),
  );
});

const leaves = (path: string) => () => {
  fixture.build({ "app.txt": "one\n", ...DONE });
  put(fixture.in("build/repo"), { [path]: "left\n" });
};
const amends = () => {
  // What Dawnshift sent in is not in this history.
  const repo = fixture.in("build/repo");
  gitIn(repo, "checkout", "--quiet", "--orphan", "other");
  fixture.build({ "app.txt": "one\n", ...DONE });
  gitIn(repo, "branch", "--force", BRANCH);
  gitIn(repo, "checkout", "--quiet", BRANCH);
};
/** As in a project whose branches have names of their own. */
const renames = () => {
  fixture.build({ "app.txt": "one\n", ...DONE });
  gitIn(fixture.in("build/repo"), "branch", "--move", "feat/x");
};
/** Commits a file with the name of git's own folder, which `git add` does not take, and drops it. */
const spoils = () => {
  fixture.build({ "app.txt": "one\n", ...DONE });
  const repo = fixture.in("build/repo");
  const input = `100644 blob ${gitIn(repo, "rev-parse", "HEAD:app.txt")}\t.git\n`;
  const tree = `${execFileSync("git", ["mktree"], { cwd: repo, input })}`.trim();
  const bad = gitIn(repo, "commit-tree", tree, "-p", "HEAD", "-m", "work");
  const good = gitIn(repo, "commit-tree", "HEAD^{tree}", "-p", bad, "-m", "work");
  gitIn(repo, "update-ref", `refs/heads/${BRANCH}`, good);
};

const breaks = () => {
  fixture.build({ "app.txt": "one\n", ...DONE });
  put(fixture.in("build/repo"), { ".git/config": "[core\n" });
};

/** Takes both sides of a merge of the owner's one by one, and leaves out what one of them brought. */
const undoesHalf = () => {
  const { origin } = fixture;
  const first = fixture.commit({ "a.txt": "one\n" });
  gitIn(origin, "checkout", "--quiet", "-b", "side", "HEAD~1");
  const side = fixture.commit({ ".github/workflows/ci.yml": "on: push\n" });
  gitIn(origin, "checkout", "--quiet", "main");
  gitIn(origin, "merge", "--quiet", "--no-edit", "side");
  const clone = fixture.in("build/repo");
  gitIn(clone, "fetch", "--quiet", origin, "main");
  gitIn(clone, "merge", "--quiet", "--ff-only", first);
  gitIn(clone, "merge", "--quiet", "--no-edit", "--strategy=ours", side);
  fixture.build({ "app.txt": "one\n", ...DONE });
};
/** Meanwhile the owner begins the default branch anew, with the same files. */
const ownerStartsAnew = () => {
  fixture.build({ "app.txt": "one\n", ...DONE });
  gitIn(fixture.origin, "checkout", "--quiet", "--orphan", "anew");
  gitIn(fixture.origin, "commit", "--quiet", "--message", "anew");
  gitIn(fixture.origin, "branch", "--move", "--force", "main");
};

test.each<[string, () => unknown, string]>([
  ["there is no new commit", () => {}, "There is no new commit"],
  ["a file is not committed", leaves("left.txt"), "?? left.txt"],
  ["a changed file is not committed", leaves("app.txt"), " M app.txt"],
  [
    "the feature's file does not say done",
    () => fixture.build({ "app.txt": "one\n" }),
    "roadmap/F1.1.md does not say `status: done`",
  ],
  [
    "a file is the owner's to change",
    () => fixture.build({ ...DONE, ".github/workflows/ci.yml": "on: push\n" }),
    ".github/workflows/ci.yml",
  ],
  [
    "a Mac would mix up a new file with one that is there",
    () => {
      // By way of the index, because this disk may not hold the two.
      const repo = fixture.in("build/repo");
      fixture.build({ "app.txt": "one\n", ...DONE });
      const blob = gitIn(repo, "rev-parse", "HEAD:app.txt");
      gitIn(repo, "update-index", "--add", "--cacheinfo", `100644,${blob},Readme.md`);
      gitIn(repo, "commit", "--quiet", "--message", "work");
      gitIn(repo, "config", "core.ignorecase", "false");
      gitIn(repo, "update-index", "--skip-worktree", "Readme.md", "README.md");
    },
    "Readme.md with README.md",
  ],
  ["history was rewritten", amends, "history was rewritten"],
  ["the branch was renamed", renames, `there is no branch ${BRANCH}`],
  [
    "the commits are on another branch",
    () => {
      gitIn(fixture.in("build/repo"), "checkout", "--quiet", "-b", "feat/x");
      fixture.build({ "app.txt": "one\n", ...DONE });
    },
    `feat/x is checked out, and not ${BRANCH}`,
  ],
  [
    "another branch is checked out in the end",
    () => {
      fixture.build({ "app.txt": "one\n", ...DONE });
      gitIn(fixture.in("build/repo"), "checkout", "--quiet", "-b", "feat/x");
    },
    `feat/x is checked out, and not ${BRANCH}`,
  ],
  [
    "no branch is checked out in the end",
    () => {
      fixture.build({ "app.txt": "one\n", ...DONE });
      gitIn(fixture.in("build/repo"), "checkout", "--quiet", "--detach");
    },
    `No branch is checked out, and not ${BRANCH}`,
  ],
  [
    "the branch last met the default branch in two places",
    undoesHalf,
    "It is not clear where the branch left `main`. Merge `origin/main` into it.",
  ],
  [
    "the branch and the default branch have no commit in common",
    ownerStartsAnew,
    "It is not clear where the branch left `main`. Merge `origin/main` into it.",
  ],
  ["git would refuse a commit", spoils, "contains '.git'"],
  ["git cannot read the clone", breaks, "bad config line 1"],
])("when %s, the work goes back once, and then the run is stuck", async (_, work, reason) => {
  await start([does(work, built), finished(built)]);
  await reaches("build stuck");
  expect(run()).toMatchObject({ sent_back: 1, attempts: 0 });
  expect(run().reason).toContain(reason);
  expect(roles()).toEqual(["builder", "builder"]);
  expect(asked(0).resume).toBeNull();
  expect(asked(0).message).toBeUndefined();
  expect(asked(1).resume).toBe(`session-${sessions - 1}`);
  expect(asked(1).message).toContain(reason);
  const back = events().filter(({ text }) => text === "The work went back to the builder");
  expect(back).toMatchObject([{ kind: "note", detail: expect.stringContaining(reason) }]);
});

test("work that is right the second time goes on", async () => {
  await start([
    does(() => fixture.build({ "app.txt": "one\n" }), built),
    does(() => fixture.build(DONE), built),
    approves(),
  ]);
  await reaches("publish running");
  // The commits that were taken out before it went back are among those that it may not rewrite.
  const before = gitIn(fixture.in("build/repo"), "rev-parse", `origin/${BRANCH}`);
  expect(before).toBe(gitIn(fixture.project.checkout, "rev-parse", `${BRANCH}~1`));
});

test("a builder that renamed the branch can put it right, also after Retry", async () => {
  const back = () => gitIn(fixture.in("build/repo"), "branch", "--move", BRANCH);
  await start([does(renames, built), finished(built), does(back, built), approves()]);
  await reaches("build stuck");
  engine.resume(1, "retry");
  await reaches("publish running");
  expect(roles()).toEqual(["builder", "builder", "builder", "reviewer"]);
  expect(gitIn(fixture.project.checkout, "show", `${BRANCH}:app.txt`)).toBe("one");
});

test("a builder whose plan is used up after it broke its clone goes on, and can put it right", async () => {
  await start([
    () => {
      breaks();
      return [
        { kind: "session", id: "used-up" },
        { kind: "usage_limit", resumeAt: null },
      ];
    },
    does(() => put(fixture.in("build/repo"), { ".git/config": "" }), built),
    approves(),
  ]);
  await reaches("build waiting_usage");
  now += 31 * 60_000;
  engine.look();
  await reaches("publish running");
  expect(asked(1)).toMatchObject({ role: "builder", resume: "used-up" });
  expect(gitIn(fixture.project.checkout, "show", `${BRANCH}:app.txt`)).toBe("one");
});

const repo = () => fixture.in("build/repo");
/** Ways to undo the commit that was sent in and to go on without a new one. */
const takesBack: [string, () => unknown, string][] = [
  [
    "staged",
    () => {
      gitIn(repo(), "reset", "--quiet", "--soft", "HEAD~1");
      put(repo(), { "README.md": "again\n" });
      gitIn(repo(), "add", "--all");
    },
    "M  README.md",
  ],
  [
    "unstaged",
    () => {
      gitIn(repo(), "reset", "--quiet", "HEAD~1");
      put(repo(), { "README.md": "again\n" });
    },
    " M README.md",
  ],
  [
    "in new files",
    () => {
      gitIn(repo(), "reset", "--quiet", "--hard", "HEAD~1");
      put(repo(), { "app.txt": "again\n" });
    },
    "?? app.txt",
  ],
];
/** What is in the clone, by its branch and by its files. */
const inClone = () => [
  gitIn(repo(), "for-each-ref", "refs/heads"),
  gitIn(repo(), "status", "--porcelain", "--untracked-files=all"),
  ...["README.md", "app.txt"].map((name) => {
    const path = join(repo(), name);
    return existsSync(path) ? readFileSync(path, "utf8") : null;
  }),
];
/** A fixer that notes what it finds in its clone, and then goes on. */
const notes =
  (seen: unknown[], then: Script): Script =>
  async (request) => {
    seen.push(inClone());
    return typeof then === "function" ? then(request) : then;
  };
const startsOver = () => gitIn(repo(), "reset", "--quiet", "--hard", `origin/${BRANCH}`);
const commitsAgain = () => {
  startsOver();
  fixture.build({ "app.txt": "again\n" });
};

test.each(takesBack)(
  "a fixer that takes back a commit and leaves changes %s is told, and can put it right",
  async (_, takeBack, line) => {
    const left: unknown[] = [];
    const found: unknown[] = [];
    await start([
      builds({ "README.md": "changed\n" }),
      finds("a name is wrong"),
      does(() => {
        takeBack();
        left.push(inClone());
      }, fixed),
      notes(found, does(commitsAgain, fixed)),
      approves(),
    ]);
    await reaches("publish running");
    expect(asked(3)).toMatchObject({ role: "fixer", resume: `session-${sessions - 2}` });
    expect(asked(3).message).toContain("history was rewritten");
    expect(asked(3).message).toContain(line);
    expect(found).toEqual(left);
    expect(gitIn(fixture.project.checkout, "show", BRANCH)).toContain("+again");
  },
);

test.each(takesBack)(
  "a fixer that takes back a commit twice and leaves changes %s makes the run stuck with that reason",
  async (_, takeBack, line) => {
    await start([
      builds({ "README.md": "changed\n" }),
      finds("a name is wrong"),
      does(takeBack, fixed),
      does(() => {
        startsOver();
        takeBack();
      }, fixed),
    ]);
    await reaches("fix stuck");
    expect(roles()).toEqual(["builder", "reviewer", "fixer", "fixer"]);
    expect(run()).toMatchObject({ sent_back: 1, attempts: 0 });
    expect(run().reason).toContain("history was rewritten");
    expect(run().reason).toContain(line);
    expect(run().reason).not.toContain("git in the workspace");
  },
);

test.each(takesBack)(
  "a fixer whose plan is used up after it took back a commit, with changes %s, goes on with them",
  async (_, takeBack) => {
    const left: unknown[] = [];
    const found: unknown[] = [];
    await start([
      builds({ "README.md": "changed\n" }),
      finds("a name is wrong"),
      () => {
        takeBack();
        left.push(inClone());
        return [
          { kind: "session", id: "used-up" },
          { kind: "usage_limit", resumeAt: null },
        ];
      },
      notes(found, does(commitsAgain, fixed)),
      approves(),
    ]);
    await reaches("fix waiting_usage");
    now += 31 * 60_000;
    engine.look();
    await reaches("publish running");
    expect(asked(3)).toMatchObject({ role: "fixer", resume: "used-up" });
    expect(asked(3).message).toBeUndefined();
    expect(found).toEqual(left);
  },
);

test("work that comes back names the branch that Dawnshift takes", async () => {
  await start([finished(built), finished(built)]);
  await reaches("build stuck");
  expect(asked(1).message).toContain(BRANCH);
});

test("a merge of the default branch alone is no work", async () => {
  await start([
    does(() => {
      const main = fixture.commit({ ...DONE, "owner.txt": "by the owner\n" });
      const repo = fixture.in("build/repo");
      gitIn(repo, "fetch", "--quiet", fixture.origin, "main");
      gitIn(repo, "merge", "--quiet", "--ff-only", main);
    }, built),
    finished(built),
  ]);
  await reaches("build stuck");
  expect(run().reason).toBe("There is no new commit.");
});

test("all that is wrong is said at once", async () => {
  await start([
    does(() => {
      fixture.build({ ".envrc": "echo\n" });
      put(fixture.in("build/repo"), { "left.txt": "left\n" });
    }, built),
    finished(built),
  ]);
  await reaches("build stuck");
  for (const reason of [".envrc", "left.txt", "status: done"]) {
    expect(asked(1).message).toContain(reason);
    expect(run().reason).toContain(reason);
  }
});

test("a commit that no review approved is not ready to publish, though an earlier one was", async () => {
  await start([builds(), approves(), fixes({ "app.txt": "two\n" }), finds("still wrong")]);
  await reaches("publish running");
  const approved = run().reviewed_sha;
  expect(approved).toBe(tip());
  ends({ kind: "findings", findings: ["it conflicts"] });
  await expect.poll(() => run().fix_rounds, { timeout: PATIENCE }).toBe(2);
  expect(tip()).not.toBe(approved);
  expect(run().reviewed_sha).toBeNull();
  expect(await isReviewed(fixture.dir, run())).toBe(false);
  expect(await isReviewed(fixture.dir, { ...run(), reviewed_sha: approved })).toBe(false);
});

const nothing: FixResult = {
  summary: "Nothing",
  dismissed: [{ finding: "the check failed", reason: "the network was down" }],
  nothing_to_fix: "the network was down",
};

/** A run whose check on GitHub has failed. */
async function failedCheck(...scripts: Script[]): Promise<void> {
  await start([builds(), approves(), ...scripts]);
  await reaches("publish running");
  ends({ kind: "done" });
  await reaches("checks running");
  ends({ kind: "findings", findings: ["a log\nof two lines"] });
}

test("after a failed check, nothing to fix is accepted without a commit", async () => {
  await failedCheck(finished(nothing), fixes({ "app.txt": "two\n" }), approves());
  await expect.poll(() => end, { timeout: PATIENCE }).toBeDefined();
  expect(state()).toBe("checks running");
  expect(brief(2)).toContain("1. a log\nof two lines");
  expect(events().slice(-3)).toMatchObject([
    { kind: "note" },
    { kind: "dismissed", text: "the check failed" },
    { kind: "nothing_to_fix", detail: "the network was down" },
  ]);

  // The next fixer is another one, though no review came between them.
  ends({ kind: "findings", findings: ["it failed again"] });
  await reaches("publish running");
  expect(asked(3).resume).toBeNull();
  expect(brief(4)).toContain("Why the fixer left it: the network was down");
});

test("nothing to fix together with a new commit is not accepted", async () => {
  await failedCheck(fixes({ "app.txt": "two\n" }, nothing), finished(nothing));
  await reaches("fix stuck");
  expect(run().reason).toContain("nothing to fix, and yet there is a new commit");
});

test("nothing to fix is refused after the findings of a review", async () => {
  await start([builds(), finds("a name is wrong"), finished(nothing), finished(nothing)]);
  await reaches("fix stuck");
  expect(run().reason).toContain("only after a failed check");
  expect(asked(3).message).toContain("only after a failed check");
});

test("a fixer that dismisses each finding and commits nothing leaves the owner to decide", async () => {
  const dismissed = [{ finding: "a name is wrong", reason: "the project uses it" }];
  const left = { ...fixed, dismissed };
  await start([builds(), finds("a name is wrong"), finished(left), finished(left)]);
  await reaches("fix stuck");
  expect(run().reason).toContain("There is no new commit.");
  expect(run().reason).toContain("a name is wrong");
  expect(run().reason).toContain("the project uses it");
});

test("each review is a new session that hears nothing from the builder, and what was dismissed", async () => {
  const dismissed = [{ finding: "a name is wrong", reason: "the project uses it" }];
  await start([
    builds(),
    finds("a name is wrong", "a test is missing"),
    fixes({ "test.txt": "a test\n" }, { ...fixed, dismissed }),
    finds("the test proves nothing"),
    fixes({ "test.txt": "a better test\n" }),
    approves(),
  ]);
  await reaches("publish running");
  const reviews = agents.requests.filter(({ role }) => role === "reviewer");
  expect(reviews.map(({ folder }) => folder)).toEqual(["review-1", "review-2", "review-3"]);
  for (const { resume, message, answer, prompt, brief } of reviews) {
    expect([resume, message, answer]).toEqual([undefined, undefined, undefined]);
    const told = `${prompt}\n${brief?.("")}`;
    expect(told).toContain("/work/in/review.diff");
    expect(told).not.toContain("SUMMARY");
    expect(told).not.toContain("red, green");
  }
  expect(brief(1)).not.toContain("the project uses it");
  for (const index of [3, 5]) {
    expect(brief(index)).toContain(
      "Finding: a name is wrong\nWhy the fixer left it: the project uses it",
    );
  }
  // The reviewer's session is not taken for that of the fixer.
  expect(asked(2).resume).toBeNull();
  expect(asked(4).resume).toBeNull();
});

test("a review is of the exact commit that was taken out", async () => {
  let head = "";
  let diff = "";
  const looks: Play = async (request) => {
    const { folder = "" } = request;
    head = gitIn(fixture.in(folder, "repo"), "rev-parse", "HEAD");
    diff = readFileSync(fixture.in("in/review.diff"), "utf8");
    return approves()(request);
  };
  await start([builds(), looks]);
  await reaches("publish running");
  expect(head).toBe(tip());
  expect(run().reviewed_sha).toBe(head);
  expect(diff).toContain("+one");
});

const SECURITY = { "review-dimensions": "[ui, security]" };

test("a feature tagged security needs both reviewers, one after the other", async () => {
  await start([builds(), approves(), finds("anyone can read it"), builds({ b: "b" })], SECURITY);
  await expect.poll(() => roles().at(-1), { timeout: PATIENCE }).toBe("fixer");
  expect(roles()).toEqual(["builder", "reviewer", "security_reviewer", "fixer"]);
  expect(run().reviewed_sha).toBeNull();
  expect(await isReviewed(fixture.dir, run())).toBe(false);
  expect(brief(3)).toContain("1. anyone can read it");
  expect(brief(2)).toContain("review the security of one feature");
  expect(contained).toContain("check security_reviewer review-2");
});

test.each([
  ["a list on the lines below", "\n  - ui\n  - security"],
  ["a list that is not set in", "\n- security"],
  ["a list with the line ends of Windows", "\r\n  - ui\r\n  - security\r"],
  ["a list over two lines", "[ui,\n  security]"],
])("the tag security counts in %s", async (_, tags) => {
  await start([builds(), approves(), approves()], { "review-dimensions": tags });
  await reaches("publish running");
  expect(roles()).toEqual(["builder", "reviewer", "security_reviewer"]);
});

test("the word security in another key is no tag", async () => {
  await start([builds(), approves()], { "review-dimensions": "\n  - ui", harm: "security" });
  await reaches("publish running");
  expect(roles()).toEqual(["builder", "reviewer"]);
});

test("what both reviewers find goes to one fixer, and both approve the same commit in the end", async () => {
  await start(
    [
      builds(),
      finds("a name is wrong"),
      finds("anyone can read it"),
      fixes({ "app.txt": "two\n" }),
      approves(),
      approves(),
    ],
    SECURITY,
  );
  await reaches("publish running");
  expect(brief(3)).toContain("1. a name is wrong\n2. anyone can read it");
  expect(run().fix_rounds).toBe(1);
  expect(await isReviewed(fixture.dir, run())).toBe(true);
});

test("a security reviewer that could not finish approves nothing", async () => {
  await start([builds(), approves(), [{ kind: "failed", reason: "no luck" }]], SECURITY);
  await expect.poll(() => run().attempts, { timeout: PATIENCE }).toBe(1);
  expect(run()).toMatchObject({ stage: "review", reviewed_sha: null });
});

test("what a reviewer only advises is in the events, and keeps nothing from going on", async () => {
  await start([
    builds(),
    finished({ verdict: "approve", findings: [], advisory: ["a long line", "a short one"] }),
  ]);
  await reaches("publish running");
  expect(events().at(-2)).toMatchObject({
    text: "The reviewer has some advice",
    detail: "a long line\na short one",
  });
});

test("a review that the plan interrupts begins again with a new reviewer", async () => {
  await start([
    builds(),
    [
      { kind: "session", id: "used-up" },
      { kind: "usage_limit", resumeAt: null },
    ],
    approves(),
  ]);
  await reaches("review waiting_usage");
  now += 31 * 60_000;
  engine.look();
  await reaches("publish running");
  expect(asked(2)).toMatchObject({ folder: "review-2" });
  expect(asked(2).resume).toBeUndefined();
});

const TEA: Question = {
  text: "Tea or coffee?",
  options: [{ label: "Tea", description: "It is there already." }],
};
const asks = (id: string): Script => [
  { kind: "session", id },
  { kind: "asked", toolUseId: `toolu-${id}`, question: TEA },
];

async function answer(id: number, text: string): Promise<void> {
  expect(answerQuestion(db, { id, text })).toEqual({ ok: true });
  now += 10_000;
  engine.look();
}

test("a question asked during fix pauses and resumes like one asked during build", async () => {
  await start([
    asks("builder"),
    builds(),
    finds("a name is wrong"),
    asks("fixer"),
    fixes({ "app.txt": "two\n" }),
    approves(),
  ]);
  await reaches("build waiting_answer");
  await answer(1, "Cocoa");
  await reaches("fix waiting_answer");
  await answer(2, "Milk");
  await reaches("publish running");

  for (const [index, session, text] of [
    [1, "builder", "Cocoa"],
    [4, "fixer", "Milk"],
  ] as const) {
    expect(asked(index)).toMatchObject({
      resume: session,
      answer: { toolUseId: `toolu-${session}`, question: TEA, text },
    });
  }
  expect(brief(1)).toContain("Question: Tea or coffee?\nAnswer: Cocoa");
  expect(brief(3)).toContain("Answer: Cocoa");
  expect(asked(3)).toMatchObject({ resume: null, answer: undefined });
  expect(brief(4)).toMatch(/Answer: Cocoa\nQuestion: Tea or coffee\?\nAnswer: Milk/);
});

test("work that comes back after an answer does not get the answer as if it were new", async () => {
  await start([asks("builder"), finished(built), builds(), approves()]);
  await reaches("build waiting_answer");
  await answer(1, "Cocoa");
  await reaches("publish running");
  expect(asked(1).answer?.text).toBe("Cocoa");
  expect(asked(2).answer).toBeUndefined();
  expect(asked(2).message).toContain("There is no new commit");
});

/** Works until the run is stopped. */
const works: Play = ({ signal }) =>
  new Promise((_, fail) => signal?.addEventListener("abort", () => fail(signal.reason)));

test("a runner that ended after the work was taken out asks for no other commit", async () => {
  await start([builds(), finds("a name is wrong"), fixes({ "app.txt": "two\n" }), works]);
  // As if it had ended just before it saved the end of the stage.
  await expect.poll(() => agents.requests.length, { timeout: PATIENCE }).toBe(4);
  write(db, () => {
    const after = "id > (SELECT max(id) FROM run_events WHERE text = ?)";
    db.prepare(`DELETE FROM run_events WHERE ${after}`).run("A fixer starts on what was found");
    db.prepare("UPDATE runs SET stage = 'fix', session_id = 'fixer'").run();
  });
  restart(finished(fixed), approves());
  await reaches("publish running");
  expect(asked(0)).toMatchObject({ role: "fixer", resume: "fixer" });
  expect(run().reviewed_sha).toBe(tip());
});

test("a runner that ended after the work came back tells the reason again, and gives no third chance", async () => {
  await start([finished(built), works]);
  await expect.poll(() => agents.requests.length, { timeout: PATIENCE }).toBe(2);
  const { message } = asked(1);
  const session = `session-${sessions}`;
  expect(message).toContain("There is no new commit");
  restart(finished(built));
  await reaches("build stuck");
  expect(asked(0)).toMatchObject({ resume: session, message });
  expect(agents.requests).toHaveLength(1);
});

test("Retry gives the same builder another chance", async () => {
  await start([finished(built), finished(built), builds(), approves()]);
  await reaches("build stuck");
  engine.resume(1, "retry");
  await reaches("publish running");
  expect(asked(2).resume).toBe(`session-${sessions - 2}`);
  expect(asked(2).message).toBeUndefined();
});

test("a container that is not closed makes the run stuck before anything runs in it", async () => {
  agents = new FakeRunner();
  engine = newEngine();
  parts.check = async () => {
    throw new Stuck("the container for the builder cannot be used");
  };
  await engine.start("example", "F1.1");
  await reaches("build stuck");
  expect(run().reason).toBe("the container for the builder cannot be used");
  expect(contained).toEqual([]);
  expect(existsSync(join(fixture.in("build/repo"), ".git"))).toBe(false);
});
