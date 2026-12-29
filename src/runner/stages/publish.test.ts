// Run 1 on its way to GitHub, in the real loop. What comes before `publish` is made up.
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Pull } from "../merge/fixture.ts";
import { push, WITH_LOGIN } from "../merge/push.ts";
import { withFreshCheckout } from "../projects/checkout.ts";
import { gitIn } from "../projects/fixture.ts";
import { BRANCH, CHANGES, CLAUDE_LOGIN, commits, RunFixture, type Work, waits } from "./fixture.ts";
import { publishStage } from "./publish.ts";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

let fixture: RunFixture;
beforeEach(() => {
  fixture = new RunFixture();
  fixture.driverSays("pending a check is running");
});
afterEach(() => fixture.end());

const open = () => fixture.pulls.filter(({ state }) => state === "open");
/** Lets the stage begin again, as a runner would that was killed in it. */
const again = async (expected = "checks running") => {
  fixture.restart({ checks: waits });
  fixture.set({ stage: "publish" });
  await fixture.reaches(expected);
};

describe("a reviewed feature gets a pull request", () => {
  test("with its id and title, and the run knows both and GitHub's time", async () => {
    const before = Date.now();
    await fixture.start("checks running");
    const [pull] = fixture.pulls as [Pull];
    expect(fixture.pulls).toHaveLength(1);
    expect(pull).toMatchObject({ title: "F1.1: Drinks", base: "main", state: "open" });
    expect(pull.head.ref).toBe(BRANCH);
    expect(fixture.run()).toMatchObject({ pr_number: pull.number, head_sha: fixture.tip() });
    // GitHub's clock is an hour ahead here.
    const { pushed_at } = fixture.run();
    expect(pushed_at).toBeGreaterThan(before + 3_500_000);
    expect(fixture.events().at(-1)).toMatchObject({ stage: "publish", kind: "done" });
  });

  test("once, though the stage runs twice, and a fix goes to the same one", async () => {
    await fixture.start("checks running");
    await again();
    expect(fixture.pulls).toHaveLength(1);
    const first = fixture.run();

    fixture.fixers.push({ work: commits({ "src/a.ts": "two\n" }) });
    fixture.restart();
    fixture.set({ stage: "fix" });
    await expect.poll(() => fixture.run().head_sha, { timeout: 60_000 }).not.toBe(first.head_sha);
    await fixture.reaches("checks running");
    expect(fixture.pulls).toHaveLength(1);
    expect(fixture.run()).toMatchObject({ pr_number: first.pr_number, head_sha: fixture.tip() });
    expect(fixture.onOrigin()).toBe(fixture.tip());
    expect(fixture.run().pushed_at).toBeGreaterThanOrEqual(first.pushed_at as number);
  });

  test("from exactly the run's branch, and nothing else is sent", async () => {
    await fixture.start("checks running");
    const refs = gitIn(fixture.origin, "for-each-ref", "--format=%(refname)").split("\n");
    expect(refs).toEqual([`refs/heads/${BRANCH}`, "refs/heads/main"]);
    expect(fixture.onOrigin()).toBe(fixture.run().reviewed_sha);
    expect(gitIn(fixture.origin, "log", "--format=%s", "main")).not.toContain("work");
  });

  test("when a runner was killed right after the push", async () => {
    await fixture.start("checks running");
    const { head_sha } = fixture.run();
    fixture.onGitHub((github) => {
      github.pulls = [];
    });
    fixture.set({ head_sha: null, pushed_at: null, pr_number: null });
    await again();
    expect(fixture.pulls).toHaveLength(1);
    expect(fixture.run()).toMatchObject({ head_sha, pr_number: fixture.pulls[0]?.number });
    expect(fixture.run().pushed_at).not.toBeNull();
  });

  test("when a runner was killed right after a later push, with that push's time", async () => {
    await fixture.start("checks running");
    const { head_sha, pushed_at } = fixture.run();
    fixture.commit({ "owner.txt": "new\n" });
    await again();
    const after = fixture.run();
    expect(after.head_sha).not.toBe(head_sha);
    fixture.set({ head_sha, pushed_at: 5 });
    await again();
    expect(fixture.run()).toMatchObject({ head_sha: after.head_sha, pushed_at: after.pushed_at });
    expect(after.pushed_at).toBeGreaterThanOrEqual(pushed_at as number);
  });
});

describe("a push", () => {
  const sends = (branch?: string) =>
    withFreshCheckout(fixture.project, () => {
      const project = { ...fixture.project, ...(branch && { defaultBranch: branch }) };
      return push(project, fixture.programs, fixture.run(), fixture.tip());
    });

  test("to the default branch is refused", async () => {
    fixture.restart({ publish: waits });
    await fixture.start("publish running");
    await expect(sends(BRANCH)).rejects.toThrow("default branch");
    expect(fixture.onOrigin()).toBe("");
    await sends();
    expect(fixture.onOrigin(), "it was only that").toBe(fixture.tip());
  });

  test("that would take a commit away is refused", async () => {
    await fixture.start("checks running");
    gitIn(fixture.origin, "branch", "--force", BRANCH, "main");
    gitIn(fixture.origin, "checkout", "--quiet", BRANCH);
    const other = fixture.commit({ "other.txt": "theirs\n" });
    gitIn(fixture.origin, "checkout", "--quiet", "main");
    // Git would refuse it as well, in other words.
    await expect(sends()).rejects.toThrow("a commit that a push would take away");
    expect(fixture.onOrigin()).toBe(other);
  });
});

test.each([
  ["https", "github.com", "username=x-access-token\npassword=the-login\n"],
  ["https", "github.com.example.com", ""],
  ["https", "example.com", ""],
  ["http", "github.com", ""],
])("git gets the login for %s://%s: %j", (protocol, host, login) => {
  const { stdout } = spawnSync("git", [...WITH_LOGIN, "credential", "fill"], {
    encoding: "utf8",
    input: `protocol=${protocol}\nhost=${host}\n\n`,
    env: { PATH: process.env.PATH, GH_TOKEN: "the-login", GIT_TERMINAL_PROMPT: "0" },
  });
  expect(stdout).toBe(login && `protocol=${protocol}\nhost=${host}\n${login}`);
});

describe("a login is never sent", () => {
  const removed =
    (files: Record<string, string>): Work =>
    (repo) => {
      commits(files)(repo);
      for (const name of Object.keys(files)) gitIn(repo, "rm", "--quiet", name);
      commits({ "src/a.ts": "one\n" })(repo);
    };
  test.each<[string, string, Work]>([
    ["GitHub", "in a file", commits({ "a.txt": "x the-login y" })],
    ["Claude", "in a file", commits({ "a.txt": `TOKEN=${CLAUDE_LOGIN}\n` })],
    ["GitHub", "in a file that goes again", removed({ "a.txt": "the-login" })],
    ["Claude", "in a file that goes again", removed({ "b/a.txt": CLAUDE_LOGIN })],
    [
      "GitHub",
      "after much else",
      commits({ "a.txt": `${"0123456789\n".repeat(100_000)}the-login` }),
    ],
    ["Claude", "in a message", commits({ "a.txt": "a" }, `It is ${CLAUDE_LOGIN}`)],
    ["GitHub", "in the name of a file", commits({ "x/the-login.txt": "a" })],
  ])("the one for %s, %s", async (whose, _, build) => {
    fixture.build = build;
    await fixture.start("publish stuck");
    const said = JSON.stringify([fixture.run(), fixture.events()]);
    expect(fixture.run().reason).toContain(`login for ${whose}`);
    expect(said).not.toContain("the-login");
    expect(said).not.toContain(CLAUDE_LOGIN);
    expect(fixture.onOrigin()).toBe("");
    expect(fixture.pulls).toEqual([]);
  });

  test("not even when it came with a fix", async () => {
    await fixture.start("checks running");
    const sent = fixture.onOrigin();
    fixture.fixers.push({ work: commits({ "a.txt": "the-login" }) });
    fixture.set({ stage: "fix" });
    fixture.restart();
    await fixture.reaches("publish stuck");
    expect(fixture.onOrigin()).toBe(sent);
  });

  test("one that the default branch already has keeps nothing back", async () => {
    fixture.commit({ "docs/a.txt": "the-login" });
    await fixture.start("checks running");
  });
});

describe("the default branch has moved on", () => {
  test("a conflict goes to a fixer with the names of the files, and the fix is sent", async () => {
    fixture.restart({ publish: waits });
    fixture.commit({ "src/a.ts": "zero\n", "src/b c.ts": "zero\n", "src/fine.ts": "zero\n" });
    fixture.build = commits({ "src/a.ts": "one\n", "src/b c.ts": "one\n" });
    await fixture.start("publish running");
    fixture.commit({ "src/a.ts": "three\n", "src/b c.ts": "three\n", "src/fine.ts": "three\n" });
    fixture.restart();
    await fixture.reaches("fix running");
    const found = fixture.events().findLast(({ kind }) => kind === "findings");
    expect(found).toMatchObject({ stage: "publish" });
    expect(found?.detail).toContain("src/a.ts");
    expect(found?.detail).toContain("src/b c.ts");
    expect(found?.detail).not.toContain("fine.ts");
    expect(fixture.onOrigin()).toBe("");
    expect(fixture.pulls).toEqual([]);

    fixture.fixers.push({
      work: (repo) => {
        gitIn(repo, "merge", "--quiet", "--strategy-option=ours", "--no-edit", "origin/main");
      },
    });
    fixture.restart();
    await fixture.reaches("checks running");
    expect(fixture.onOrigin()).toBe(fixture.run().reviewed_sha);
  });

  test("again and again: each time it is merged in, without another review", async () => {
    await fixture.start("checks running");
    const { reviewed_sha } = fixture.run();
    for (const text of ["1\n", "2\n", "3\n"]) {
      const sent = fixture.run().head_sha;
      fixture.commit({ "owner.txt": text });
      fixture.driverSays("behind it lacks commits", "pending it runs");
      await expect.poll(() => fixture.run().head_sha, { timeout: 60_000 }).not.toBe(sent);
      await fixture.reaches("checks running");
    }
    expect(fixture.run()).toMatchObject({ reviewed_sha, fix_rounds: 0 });
    const stages = fixture.events().filter(({ kind }) => kind === "done");
    expect(stages.map(({ stage }) => stage)).toEqual([
      ...["build", "review", "publish"],
      ...["publish", "publish", "publish"],
    ]);
    expect(fixture.onOrigin()).toBe(fixture.tip());
    expect(gitIn(fixture.origin, "show", `${BRANCH}:owner.txt`)).toBe("3");
    expect(gitIn(fixture.origin, "show", `${BRANCH}:src/a.ts`)).toBe("one");
    const first = ["log", "--first-parent", "--format=%an", `${reviewed_sha}..${BRANCH}`];
    expect(gitIn(fixture.origin, ...first)).toBe("Dawnshift\nDawnshift\nDawnshift");
    expect(gitIn(fixture.origin, "merge-base", BRANCH, "main")).toBe(
      gitIn(fixture.origin, "rev-parse", "main"),
    );
    expect(open()).toHaveLength(1);
  });

  test("no file of the clone changes for that, and no branch is checked out", async () => {
    await fixture.start("checks running");
    fixture.commit({ "owner.txt": "1\n" });
    await again();
    const { checkout } = fixture.project;
    expect(gitIn(checkout, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(gitIn(checkout, "reflog", "--format=%gs", "HEAD")).not.toContain("dawnshift/");
  });
});

describe("only what a review approved is sent", () => {
  const onTop: Work = commits({ "src/a.ts": "not seen\n" });
  const mergesMore: Work = (repo) => {
    gitIn(repo, "merge", "--quiet", "--no-commit", "--no-ff", "origin/main");
    commits({ "src/a.ts": "not seen\n" })(repo);
  };
  const mergesOther: Work = (repo) => {
    gitIn(repo, "checkout", "--quiet", "-b", "side", "origin/main");
    commits({ "side.txt": "not seen\n" })(repo);
    gitIn(repo, "checkout", "--quiet", BRANCH);
    gitIn(repo, "merge", "--quiet", "--no-ff", "--no-edit", "side");
  };
  const before: Work = (repo) => gitIn(repo, "reset", "--quiet", "--hard", "HEAD~1");
  test.each<[string, Work]>([
    ["a commit on top", onTop],
    ["a merge of the default branch with a change in it", mergesMore],
    ["a merge of something else", mergesOther],
    ["a commit before it", before],
    [
      "a clean merge on top of a commit that is not",
      (repo) => {
        onTop(repo);
        gitIn(repo, "merge", "--quiet", "--no-ff", "--no-edit", "origin/main");
      },
    ],
  ])("not %s", async (_, work) => {
    fixture.restart({ publish: waits });
    await fixture.start("publish running");
    fixture.commit({ "owner.txt": "1\n" });
    await fixture.agent(fixture.run(), work);
    fixture.restart();
    await fixture.reaches("publish stuck");
    expect(fixture.run().reason).toContain("no review");
    expect(fixture.onOrigin()).toBe("");
  });

  test("not without any review", async () => {
    fixture.restart({ publish: waits });
    await fixture.start("publish running");
    fixture.set({ reviewed_sha: null });
    fixture.restart();
    await fixture.reaches("publish stuck");
    expect(fixture.onOrigin()).toBe("");
  });
});

describe("the feature changed on the default branch before the first push", () => {
  test.each(CHANGES)("%s: the run is stuck, and nothing is sent", async (_, change) => {
    fixture.restart({ publish: waits });
    await fixture.start("publish running");
    change(fixture);
    fixture.restart();
    await fixture.reaches("publish stuck");
    expect(fixture.run().reason).toMatch(/changed after .*Stop .*new Start/s);
    expect(fixture.onOrigin()).toBe("");
    expect(fixture.pulls).toEqual([]);
  });
});

describe("pull requests from elsewhere", () => {
  test.each<[string, Partial<Pull>]>([
    ["stranger", {}],
    // Someone who has the project can have a copy of it under another name.
    ["{owner}", {}],
    ["{owner}", { head: { ref: BRANCH, owner: "{owner}", repo: null } }],
    ["{owner}", { state: "closed", merged_at: "2026-12-29T00:00:00Z" }],
  ])("one of %s with the run's branch name is not taken for its own", async (owner, changes) => {
    const theirs = fixture.fork(owner, changes);
    const before = fixture.pulls;
    await fixture.start("checks running");
    expect(fixture.run().pr_number).toBe(theirs + 1);
    fixture.fork(owner, changes);
    await again();
    expect(fixture.run().pr_number).toBe(theirs + 1);
    expect(fixture.pulls.filter(({ head }) => head.repo === 1)).toHaveLength(1);
    expect(fixture.pulls[0]).toEqual(before[0]);
  });
});

describe("a pull request that a stranger opens from the run's own branch", () => {
  /** Stops at the moment between the push and the opening of the pull request. */
  const pushed = async () => {
    fixture.release();
    fixture.holdsAnswers = "-f title=";
    await fixture.start("publish running");
    const creates = () => fixture.asked("api", "--method", "POST").length;
    await expect.poll(creates, { timeout: 60_000 }).toBe(1);
  };

  test("into another branch does not keep Dawnshift from opening its own", async () => {
    await pushed();
    const theirs = fixture.strangerOpens("production");
    fixture.holdsAnswers = false;
    await fixture.reaches("checks running");
    expect(fixture.run().pr_number).toBe(theirs + 1);
    await again();
    expect(fixture.run().pr_number).toBe(theirs + 1);
    expect(fixture.pulls).toMatchObject([
      { by: "stranger", base: "production", state: "open" },
      { by: "owner", base: "main", state: "open" },
    ]);
  });

  test("into the default branch, before Dawnshift's own: the run is stuck and says so", async () => {
    await pushed();
    const theirs = fixture.strangerOpens("main");
    fixture.holdsAnswers = false;
    // GitHub refuses a second one, and the next try sees why.
    await expect.poll(() => fixture.run().attempts, { timeout: 60_000 }).toBe(1);
    fixture.skip(60_000);
    const status = () => fixture.run().status;
    await expect.poll(status, { timeout: 60_000 }).toBe("stuck");
    expect(fixture.run().reason).toMatch(new RegExp(`someone else opened .*#${theirs}`));
    expect(fixture.run().pr_number).toBeNull();
    expect(fixture.pulls).toMatchObject([{ number: theirs, state: "open", said: [] }]);
    expect(fixture.ticks).toBe(0);

    // The owner closes it.
    fixture.onGitHub(({ pulls }) => Object.assign(pulls?.[0] ?? {}, { state: "closed" }));
    fixture.engine.resume(1, "retry");
    await fixture.reaches("checks running");
    expect(fixture.run().pr_number).toBe(theirs + 1);
  });

  test("after Dawnshift's own was closed is not taken for it", async () => {
    await fixture.start("checks running");
    fixture.onGitHub(({ pulls }) => Object.assign(pulls?.[0] ?? {}, { state: "closed" }));
    fixture.strangerOpens("main");
    await again("publish stuck");
    expect(fixture.run().reason).toContain("#1 was closed");
    expect(fixture.run().pr_number).toBe(1);
  });
});

test("a commit that somebody else pushed to the branch is not sent over", async () => {
  await fixture.start("checks running");
  gitIn(fixture.origin, "checkout", "--quiet", BRANCH);
  const theirs = fixture.commit({ "src/a.ts": "theirs\n" });
  gitIn(fixture.origin, "checkout", "--quiet", "main");
  await again("publish stuck");
  expect(fixture.run().reason).toContain("someone else pushed");
  expect(fixture.onOrigin()).toBe(theirs);
});

test("a branch with the run's name that somebody made before is not used", async () => {
  gitIn(fixture.origin, "branch", BRANCH, "main");
  await fixture.start("publish stuck");
  expect(fixture.run().reason).toContain("someone else pushed");
  expect(fixture.pulls).toEqual([]);
});

test("a pull request that was closed on GitHub is the owner's to open again", async () => {
  await fixture.start("checks running");
  fixture.onGitHub(({ pulls }) => Object.assign(pulls?.[0] ?? {}, { state: "closed" }));
  await again("publish stuck");
  expect(fixture.run().reason).toContain("closed");
  expect(fixture.pulls).toHaveLength(1);
});

test("what the owner added since is held against what the run changes", async () => {
  fixture.restart({ publish: waits });
  fixture.build = commits({ "AGENTS.md": "mine\n", "src/a.ts": "one\n" });
  await fixture.start("publish running");
  // A link, whatever this disk makes of it.
  writeFileSync(join(fixture.root, "target"), "AGENTS.md");
  const blob = gitIn(fixture.origin, "hash-object", "-w", join(fixture.root, "target"));
  const link = `120000,${blob},CLAUDE.md`;
  gitIn(fixture.origin, "update-index", "--add", "--cacheinfo", link);
  gitIn(fixture.origin, "commit", "--quiet", "--message", "a link");
  gitIn(fixture.origin, "reset", "--quiet", "--hard");
  fixture.restart();
  await fixture.reaches("publish stuck");
  expect(fixture.run().reason).toContain("AGENTS.md");
  expect(fixture.onOrigin()).toBe("");
});

test("a pull request that opens after the run was stopped is closed at once", async () => {
  fixture.restart({ publish: waits });
  await fixture.start("publish running");
  const stop = new AbortController();
  fixture.holdsAnswers = "-f title=";
  const work = publishStage(fixture.parts)(fixture.run(), {
    signal: stop.signal,
    save: () => stop.signal.throwIfAborted(),
    note: () => {},
    events: () => fixture.events(),
    answer: () => undefined,
    answers: () => [],
  });
  const creates = () => fixture.asked("api", "--method", "POST").length;
  await expect.poll(creates, { timeout: 60_000 }).toBe(1);
  stop.abort(new Error("the run was stopped"));
  fixture.holdsAnswers = false;
  await expect(work).rejects.toThrow("the run was stopped");
  expect(fixture.pulls).toMatchObject([{ state: "closed" }]);
});
