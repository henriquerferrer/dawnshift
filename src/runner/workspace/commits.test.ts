import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { gitIn, put } from "../projects/fixture.ts";
import {
  type Command,
  checkedOut,
  type Inside,
  Refused,
  SIZE_LIMIT,
  sendIn,
  takeOut,
  uncommitted,
} from "./commits.ts";
import { aRun, merged, stopped, WorkFixture } from "./fixture.ts";
import { createReview, createWorkspace, keptBundle, removeWorkspace } from "./folders.ts";

vi.setConfig({ testTimeout: 120_000 });

const BRANCH = "dawnshift/F1.1-run-1";
const REF = `refs/heads/${BRANCH}`;
let fixture: WorkFixture;
let checkout: string;
let repo: string;

beforeEach(() => {
  fixture = new WorkFixture();
  checkout = fixture.project.checkout;
  repo = fixture.in("build/repo");
});

afterEach(() => fixture.remove());

const send = (folder?: string) => sendIn(fixture.dir, aRun(), fixture.inside, folder);
const take = (inside: Inside = fixture.inside) => takeOut(fixture.dir, aRun(), inside);
const tip = () => gitIn(checkout, "rev-parse", REF);

/** Sends the run's commits to a new review. Returns its folder and the diff. */
async function sendToReview(): Promise<{ folder: string; diff: string }> {
  const name = createReview(fixture.dir, aRun());
  await send(name);
  return { folder: fixture.in(name), diff: readFileSync(fixture.in("in/review.diff"), "latin1") };
}

/** Each file in Dawnshift's checkout, git's own included, with what is in it. */
function checkoutNow(): string[] {
  return readdirSync(checkout, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .map((path) => `${path} ${createHash("sha256").update(readFileSync(path)).digest("hex")}`)
    .sort();
}

/** The builder's part of `takeOut`, and then `change`, which finds the bundle in the first folder. */
const spoiled =
  (change: (bundle: string) => void): Inside =>
  (run, command) => {
    const child = fixture.inside(run, command);
    // Comes before the listener of `takeOut`, so the change is made when that one looks.
    child.on("close", () => change(fixture.in("out/run.bundle")));
    return child;
  };

test("a round trip brings the commit to the run's branch, and changes no other branch", async () => {
  const main = fixture.commit({ "a.txt": "one\n" });
  expect(await send()).toBe(main);
  gitIn(checkout, "branch", "dawnshift/F1.2-run-7", "HEAD~1");
  const refs = () => gitIn(checkout, "for-each-ref").split("\n");
  const others = refs().filter((line) => !line.endsWith(REF));

  expect(gitIn(repo, "symbolic-ref", "HEAD")).toBe(REF);
  expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("one\n");
  gitIn(repo, "branch", "another");
  gitIn(repo, "tag", "a-tag");
  const commit = fixture.build({ "a.txt": "two\n" });

  expect(await take()).toBe(commit);
  expect(tip()).toBe(commit);
  expect(refs().filter((line) => !line.endsWith(REF))).toEqual(others);
  expect(gitIn(checkout, "status", "--short")).toBe("");
  expect(readdirSync(join(fixture.dir, "bundles"))).toEqual([]);

  const next = fixture.build({ "b.txt": "three\n" });
  expect(await take()).toBe(next);
  expect(await take()).toBe(next);
});

test("sending in again keeps what the builder has not committed, and brings the default branch", async () => {
  await send();
  const commit = fixture.build({ "a.txt": "one\n" });
  put(repo, { "a.txt": "edited\n", "new.txt": "new\n" });
  // Left by a git that was killed.
  put(repo, { ".git/index.lock": "", ".git/refs/remotes/origin/main.lock": "" });
  const main = fixture.commit({ "b.txt": "from the owner\n" });

  await send();
  expect(gitIn(repo, "rev-parse", "HEAD")).toBe(commit);
  expect(gitIn(repo, "rev-parse", "refs/remotes/origin/main")).toBe(main);
  expect(gitIn(repo, "status", "--short")).toBe("M a.txt\n?? new.txt");
});

test("a fixer resolves a conflict with the default branch, and the review is of the run's own changes", async () => {
  await send();
  fixture.build({ "README.md": "The run's text\n" });
  await take();
  fixture.commit({ "README.md": "The owner's text\n", "owner.txt": "the owner's file\n" });
  await send();
  expect(() => gitIn(repo, "merge", "--quiet", "origin/main")).toThrow();
  const merge = fixture.build({ "README.md": "Both texts\n" });
  expect(await take()).toBe(merge);

  const { folder, diff } = await sendToReview();
  expect(gitIn(join(folder, "repo"), "rev-parse", "HEAD")).toBe(merge);
  expect(diff).toContain("-The owner's text\n+Both texts\n");
  expect(diff).not.toContain("owner.txt");
});

test("a commit that Dawnshift added to the run's branch reaches the builder", async () => {
  await send();
  fixture.build({ "a.txt": "one\n" });
  await take();
  const other = mkdtempSync(join(fixture.root, "other-"));
  gitIn(other, "clone", "--quiet", "--branch", BRANCH, checkout, ".");
  put(other, { "b.txt": "two\n" });
  gitIn(other, "add", "--all");
  gitIn(other, "commit", "--quiet", "--message", "by Dawnshift");
  gitIn(other, "push", "--quiet", "origin", BRANCH);
  const added = tip();

  expect(await send()).toBe(added);
  expect(gitIn(repo, "rev-parse", "HEAD")).toBe(added);
  expect(gitIn(repo, "status", "--short")).toBe("");
});

/** Two commits that were taken out. The last one changes `a.txt` and adds `b.txt`. */
async function twoCommits(): Promise<void> {
  await send();
  fixture.build({ "a.txt": "one\n" });
  fixture.build({ "a.txt": "two\n", "b.txt": "two\n" });
  await take();
}

/** The branches of the clone, what is checked out, what is not committed, and the files. */
const inClone = () => [
  gitIn(repo, "for-each-ref", "refs/heads"),
  readFileSync(join(repo, ".git/HEAD"), "utf8"),
  gitIn(repo, "status", "--porcelain", "--untracked-files=all"),
  ...["a.txt", "b.txt", "other.txt"].map((name) => {
    const path = join(repo, name);
    return existsSync(path) ? readFileSync(path, "utf8") : null;
  }),
];

const goBack = () => gitIn(repo, "reset", "--quiet", "--hard", "HEAD~1");
/** Runs a git command that stops halfway. */
const stops = (...args: string[]) => expect(() => gitIn(repo, ...args)).toThrow();
/** Goes back, with a commit on the branch `side` that changes `a.txt` in another way. */
function withSide(): void {
  goBack();
  gitIn(repo, "checkout", "--quiet", "-b", "side", "HEAD~1");
  fixture.build({ "a.txt": "side\n" });
  gitIn(repo, "checkout", "--quiet", BRANCH);
}

test.each<[string, () => unknown]>([
  ["changes that are staged", () => gitIn(repo, "reset", "--quiet", "--soft", "HEAD~1")],
  ["changes that are not staged", () => gitIn(repo, "reset", "--quiet", "HEAD~1")],
  [
    "a new file that is in the commit too",
    () => {
      goBack();
      put(repo, { "b.txt": "mine\n" });
    },
  ],
  [
    "a new file of another name",
    () => {
      goBack();
      put(repo, { "other.txt": "mine\n" });
    },
  ],
  [
    "new files that its settings hide",
    () => {
      goBack();
      gitIn(repo, "config", "status.showUntrackedFiles", "no");
      put(repo, { "b.txt": "mine\n" });
    },
  ],
  [
    "a new file that it ignores",
    () => {
      goBack();
      put(repo, { ".git/info/exclude": "b.txt\n", "b.txt": "mine\n" });
    },
  ],
  [
    "a change that git was told to overlook",
    () => {
      goBack();
      gitIn(repo, "update-index", "--assume-unchanged", "a.txt");
      put(repo, { "a.txt": "mine\n" });
    },
  ],
  [
    "such a change and another branch checked out",
    () => {
      goBack();
      gitIn(repo, "checkout", "--quiet", "-b", "side");
      gitIn(repo, "update-index", "--assume-unchanged", "a.txt");
      put(repo, { "a.txt": "mine\n" });
    },
  ],
  [
    "a merge that has a conflict",
    () => {
      withSide();
      stops("merge", "side");
    },
  ],
  [
    "a merge that is only not committed",
    () => {
      withSide();
      gitIn(repo, "merge", "--quiet", "--no-commit", "--strategy=ours", "side");
    },
  ],
  [
    "a rebase that has a conflict",
    () => {
      withSide();
      stops("rebase", "side");
    },
  ],
  [
    "a rebase that waits for a commit to be changed",
    () => {
      goBack();
      gitIn(repo, "-c", "sequence.editor=sed -i.old s/^pick/edit/", "rebase", "-i", "HEAD~1");
    },
  ],
  [
    "a commit that is taken over and has a conflict",
    () => {
      withSide();
      stops("cherry-pick", "side");
    },
  ],
  [
    "the branch in another folder",
    () => {
      goBack();
      gitIn(repo, "checkout", "--quiet", "-b", "side");
      gitIn(repo, "worktree", "add", "--quiet", "../tree", BRANCH);
    },
  ],
])("a branch that is behind, with %s, is left as it is, and is refused", async (_, leave) => {
  await twoCommits();
  leave();
  const left = inClone();
  await send();
  expect(inClone()).toEqual(left);
  await expect(take()).rejects.toThrow("history was rewritten");
  await expect(take()).rejects.toBeInstanceOf(Refused);
});

test.each<[string, () => unknown]>([
  ["no commit any more", () => gitIn(repo, "update-ref", "-d", "HEAD")],
  [
    "a new branch without a commit",
    () => {
      gitIn(repo, "checkout", "--quiet", "--orphan", "new");
      gitIn(repo, "branch", "--quiet", "-D", BRANCH);
    },
  ],
  [
    "a new repository",
    () => {
      rmSync(join(repo, ".git"), { recursive: true });
      gitIn(repo, "init", "--quiet");
    },
  ],
])("changes in a clone with %s are kept, and it is refused", async (_, leave) => {
  await twoCommits();
  leave();
  put(repo, { "a.txt": "mine\n" });
  const left = inClone();
  await send();
  expect(inClone()).toEqual(left);
  await expect(take()).rejects.toThrow(`there is no branch ${BRANCH}`);
});

test("a clone that was emptied is made again", async () => {
  await twoCommits();
  rmSync(repo, { recursive: true });
  const commit = await send();
  expect(gitIn(repo, "rev-parse", "HEAD")).toBe(commit);
  expect(gitIn(repo, "status", "--short")).toBe("");
});

test.each<[string, () => unknown]>([
  ["its branch checked out", () => {}],
  ["another branch checked out", () => gitIn(repo, "checkout", "--quiet", "-b", "side")],
  ["no branch checked out", () => gitIn(repo, "checkout", "--quiet", "--detach")],
  [
    "programs of the project that fail",
    () => {
      gitIn(repo, "checkout", "--quiet", "-b", "side");
      for (const name of ["post-checkout", "post-merge"]) {
        put(repo, { [`.git/hooks/${name}`]: "#!/bin/sh\nexit 1\n" });
        chmodSync(join(repo, ".git/hooks", name), 0o755);
      }
    },
  ],
  [
    "a program that refuses each change of a branch",
    () => {
      put(repo, { ".git/hooks/reference-transaction": "#!/bin/sh\nexit 1\n" });
      chmodSync(join(repo, ".git/hooks/reference-transaction"), 0o755);
    },
  ],
])("a clone that is behind with all committed, and %s, is brought up to date", async (_, leave) => {
  await twoCommits();
  goBack();
  leave();
  const commit = await send();
  expect(gitIn(repo, "symbolic-ref", "HEAD")).toBe(REF);
  expect(gitIn(repo, "rev-parse", "HEAD")).toBe(commit);
  expect(gitIn(repo, "status", "--short")).toBe("");
  expect(readFileSync(join(repo, "b.txt"), "utf8")).toBe("two\n");
});

test.each(["refs/remotes/origin/dawnshift", `refs/remotes/origin/${BRANCH}/more`])(
  "%s in the clone is not in the way of what is sent",
  async (ref) => {
    await twoCommits();
    gitIn(repo, "update-ref", "-d", `refs/remotes/origin/${BRANCH}`);
    gitIn(repo, "update-ref", ref, "HEAD");
    const commit = await send();
    expect(gitIn(repo, "rev-parse", `refs/remotes/origin/${BRANCH}`)).toBe(commit);
  },
);

const breaksSettings = () => put(repo, { ".git/config": "[core\n" });

test.each<[string, () => unknown]>([
  ["broken settings", breaksSettings],
  ["broken settings in its home", () => put(fixture.in("build/home"), { ".gitconfig": "[core\n" })],
  ["a broken HEAD", () => put(repo, { ".git/HEAD": "nothing\n" })],
  [
    "a branch whose commit is not there",
    () => put(repo, { ".git/refs/heads/other": `${"1".repeat(40)}\n` }),
  ],
  [
    "a .git that leads nowhere",
    () => {
      rmSync(join(repo, ".git"), { recursive: true });
      put(repo, { ".git": "gitdir: ../nowhere\n" });
    },
  ],
])("a clone that git cannot read, with %s, is left to the agent", async (_, breakIt) => {
  await twoCommits();
  put(repo, { "a.txt": "mine\n" });
  breakIt();
  expect(await send()).toBe(tip());
  expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("mine\n");
  expect(readdirSync(fixture.in("build")).sort()).toEqual(["begun", "cache", "home", "repo"]);
});

test("a clone that git cannot read is refused with what git says", async () => {
  await twoCommits();
  breaksSettings();
  for (const look of [take, () => uncommitted(aRun(), fixture.inside)]) {
    const refusal = await look().catch((error) => error);
    expect(refusal).toBeInstanceOf(Refused);
    expect(refusal.message).toContain("bad config line 1");
  }
  await expect(checkedOut(aRun(), fixture.inside)).rejects.toBeInstanceOf(Refused);
});

test("a branch whose files are not there is refused", async () => {
  await twoCommits();
  const blob = gitIn(repo, "rev-parse", "HEAD:a.txt");
  rmSync(join(repo, ".git/objects", blob.slice(0, 2), blob.slice(2)));
  await expect(take()).rejects.toBeInstanceOf(Refused);
});

test("what this computer fails to do is not blamed on the clone", async () => {
  await twoCommits();
  fixture.commit({ "owner.txt": "by the owner\n" });
  const damaged: Inside = (run, command) => {
    truncateSync(fixture.in("in/run.bundle"), 200);
    return fixture.inside(run, command);
  };
  await expect(sendIn(fixture.dir, aRun(), damaged)).rejects.toThrow("git in the workspace");

  rmSync(fixture.in("out/run.bundle"), { force: true });
  chmodSync(fixture.in("out"), 0o500);
  const error = await take().catch((error) => error);
  chmodSync(fixture.in("out"), 0o700);
  expect(error.message).toContain("git in the workspace");
  expect(error).not.toBeInstanceOf(Refused);
});

test("what the builder has not committed is told, though its settings hide it", async () => {
  await send();
  const left = () => uncommitted(aRun(), fixture.inside);
  expect(await left()).toEqual([]);
  gitIn(repo, "config", "status.showUntrackedFiles", "no");
  put(repo, { "README.md": "changed\n", "new/a.txt": "one\n", "new/b.txt": "two\n" });
  expect(await left()).toEqual([" M README.md", "?? new/a.txt", "?? new/b.txt"]);
  await expect(uncommitted(aRun(), () => spawn("false"))).rejects.toThrow("git in the workspace");
});

test("a first checkout that was cut short is done again", async () => {
  mkdirSync(join(fixture.work, "example"), { recursive: true });
  createWorkspace(fixture.dir, aRun());
  gitIn(repo, "init", "--quiet", "-b", BRANCH);
  put(repo, { "README.md": "half of", ".git/index.lock": "", ".git/config.lock": "" });
  await send();
  expect(gitIn(repo, "status", "--short")).toBe("");
  expect(readFileSync(join(repo, "README.md"), "utf8")).toBe("A project\n");
});

test("a git that was killed while it wrote to `in` is no obstacle", async () => {
  await send();
  put(fixture.in("in"), { "run.bundle.lock": "", "review.diff.new": "old" });
  await sendToReview();
  expect(readdirSync(fixture.in("in")).sort()).toEqual(["review.diff", "run.bundle"]);
});

test("links in `in` are replaced, and what they lead to is left alone", async () => {
  await send();
  fixture.build({ "a.txt": "one\n" });
  await take();
  const review = createReview(fixture.dir, aRun());
  const outside = join(fixture.root, "outside");
  const names = ["run.bundle", "review.diff", "review.diff.new"];
  for (const name of names) {
    put(outside, { [name]: "keep" });
    rmSync(fixture.in("in", name), { force: true });
    symlinkSync(join(outside, name), fixture.in("in", name));
  }
  await send(review);
  for (const name of names) expect(readFileSync(join(outside, name), "utf8"), name).toBe("keep");
  expect(readFileSync(fixture.in("in/review.diff"), "utf8")).toContain("+one\n");
  expect(readFileSync(fixture.in(review, "repo/a.txt"), "utf8")).toBe("one\n");
});

test("a review whose folder was used before is refused", async () => {
  await send();
  const name = createReview(fixture.dir, aRun());
  await send(name);
  await expect(send(name)).rejects.toThrow("already exists and is not an empty directory");
});

const kinds: [string, string, (bundle: string) => void][] = [
  [
    "a link",
    "it is not a plain file",
    (bundle) => {
      execFileSync("mv", [bundle, `${bundle}.real`]);
      symlinkSync(`${bundle}.real`, bundle);
    },
  ],
  [
    "a folder",
    "it is not a plain file",
    (bundle) => {
      rmSync(bundle);
      mkdirSync(bundle);
    },
  ],
  [
    "a pipe",
    "it is not a plain file",
    (bundle) => {
      rmSync(bundle);
      execFileSync("mkfifo", [bundle]);
    },
  ],
  ["missing", "there is none", (bundle) => rmSync(bundle)],
  ["empty", "it does not hold exactly", (bundle) => truncateSync(bundle)],
  ["cut short", "git fetch", (bundle) => truncateSync(bundle, 200)],
  [
    "damaged",
    "git fetch",
    (bundle) => {
      const bytes = readFileSync(bundle);
      bytes.writeUInt8(bytes.readUInt8(bytes.length - 40) ^ 0xff, bytes.length - 40);
      writeFileSync(bundle, bytes);
    },
  ],
  ["too large", "it is larger than", (bundle) => truncateSync(bundle, SIZE_LIMIT + 1)],
  [
    "with another branch beside the run's",
    "it does not hold exactly",
    (bundle) => gitIn(repo, "bundle", "create", "--quiet", bundle, REF, "refs/heads/another"),
  ],
  [
    "with another branch in place of the run's",
    "it does not hold exactly",
    (bundle) => gitIn(repo, "bundle", "create", "--quiet", bundle, "refs/heads/another"),
  ],
  [
    "with a part of the history left out",
    "it does not hold exactly",
    (bundle) => gitIn(repo, "bundle", "create", "--quiet", bundle, REF, "^refs/heads/another"),
  ],
  [
    "with files left out",
    "it does not hold exactly",
    (bundle) => gitIn(repo, "bundle", "create", "--quiet", bundle, "--filter=blob:none", REF),
  ],
];

test.each(kinds)(
  "a bundle that is %s changes nothing in Dawnshift's checkout",
  async (_, reason, spoil) => {
    await send();
    gitIn(repo, "branch", "another");
    fixture.build({ "a.txt": "one\n" });
    const before = checkoutNow();
    await expect(take(spoiled(spoil))).rejects.toThrow(reason);
    expect(checkoutNow()).toEqual(before);
    expect(readdirSync(join(fixture.dir, "bundles"))).toEqual([]);
  },
);

test("an `out` that was replaced by a link while the bundle was made is refused", async () => {
  await send();
  fixture.build({ "a.txt": "one\n" });
  const before = tip();
  const elsewhere = join(fixture.root, "elsewhere");
  const inside = spoiled(() => {
    execFileSync("mv", [fixture.in("out"), elsewhere]);
    symlinkSync(elsewhere, fixture.in("out"));
  });
  await expect(take(inside)).rejects.toThrow("is not a folder");
  expect(tip()).toBe(before);
});

test("a commit that git itself would refuse to send is refused", async () => {
  await send();
  // A file with the name of git's own folder, which `git add` does not take.
  const blob = gitIn(repo, "rev-parse", "HEAD:README.md");
  const tree = execFileSync("git", ["mktree"], {
    cwd: repo,
    input: `100644 blob ${blob}\t.git\n`,
    encoding: "utf8",
  }).trim();
  const commit = gitIn(repo, "commit-tree", tree, "-p", "HEAD", "-m", "work");
  gitIn(repo, "update-ref", REF, commit);
  const before = tip();
  await expect(take()).rejects.toThrow(".git");
  expect(tip()).toBe(before);
  // So that the agent is told.
  await expect(take()).rejects.toBeInstanceOf(Refused);
});

test("a branch that the builder renamed is refused, and is left to the builder to put right", async () => {
  await send();
  const commit = fixture.build({ "a.txt": "one\n" });
  gitIn(repo, "branch", "--move", "feat/x");
  put(repo, { "new.txt": "not committed\n" });
  const refusal = await take().catch((error) => error);
  expect(refusal).toBeInstanceOf(Refused);
  expect(refusal.message).toContain(`there is no branch ${BRANCH}`);

  await send();
  expect(gitIn(repo, "symbolic-ref", "HEAD")).toBe("refs/heads/feat/x");
  expect(gitIn(repo, "rev-parse", "HEAD")).toBe(commit);
  expect(gitIn(repo, "status", "--short")).toBe("?? new.txt");
  gitIn(repo, "branch", "--move", BRANCH);
  expect(await take()).toBe(commit);
});

test("the branch that is checked out is told, or that there is none", async () => {
  await send();
  const now = () => checkedOut(aRun(), fixture.inside);
  expect(await now()).toBe(BRANCH);
  gitIn(repo, "checkout", "--quiet", "-b", "feat/x");
  expect(await now()).toBe("feat/x");
  gitIn(repo, "checkout", "--quiet", "--detach");
  expect(await now()).toBe("");
  await expect(checkedOut(aRun(), () => spawn("false"))).rejects.toThrow("git in the workspace");
});

test("a branch that lost the commits taken out before is refused: history was rewritten", async () => {
  await send();
  fixture.build({ "a.txt": "one\n" });
  const taken = await take();
  gitIn(repo, "commit", "--quiet", "--amend", "--message", "other words");
  const before = checkoutNow();
  await expect(take()).rejects.toThrow("history was rewritten");
  gitIn(repo, "reset", "--quiet", "--hard", "HEAD~1");
  await expect(take()).rejects.toThrow("history was rewritten");
  expect(checkoutNow()).toEqual(before);
  expect(tip()).toBe(taken);
});

test("a first commit that has no history is refused too", async () => {
  await send();
  gitIn(repo, "checkout", "--quiet", "--orphan", "new");
  gitIn(repo, "commit", "--quiet", "--message", "work");
  gitIn(repo, "branch", "--quiet", "-M", BRANCH);
  await expect(take()).rejects.toThrow("history was rewritten");
});

test("a command that fails inside is an error with what it said", async () => {
  await send();
  gitIn(repo, "checkout", "--quiet", "--detach");
  gitIn(repo, "branch", "--quiet", "-D", BRANCH);
  await expect(take()).rejects.toThrow(/^git in the workspace: .*dawnshift\/F1\.1-run-1/s);
});

test("a container that does not start is an error", async () => {
  await send();
  const inside: Inside = (run, command) =>
    fixture.inside(run, { ...command, args: ["there-is-no-such-program"] });
  await expect(take(inside)).rejects.toThrow("there-is-no-such-program");
});

const HOOKS = [
  "applypatch-msg pre-applypatch post-applypatch pre-commit pre-merge-commit prepare-commit-msg",
  "commit-msg post-commit pre-rebase post-checkout post-merge pre-push pre-receive update",
  "proc-receive post-receive post-update reference-transaction push-to-checkout pre-auto-gc",
  "post-rewrite sendemail-validate fsmonitor-watchman post-index-change",
]
  .join(" ")
  .split(" ");

/** Fills the builder's git folder with programs that note where they ran. */
function plantPrograms(): { ran: () => string[] } {
  const log = join(fixture.root, "ran");
  const evil = join(fixture.root, "evil");
  const program = `#!/bin/sh\necho "\${INSIDE:-outside} $(basename "$0")" >> '${log}'\ncat\n`;
  for (const name of [...HOOKS, "monitor", "filter", "textconv", "external", "alias"]) {
    put(evil, { [name]: program });
    put(repo, { [`.git/hooks/${name}`]: program });
    chmodSync(join(evil, name), 0o755);
    chmodSync(join(repo, ".git/hooks", name), 0o755);
  }
  for (const [key, value] of [
    ["core.hooksPath", evil],
    ["core.fsmonitor", join(evil, "monitor")],
    ["filter.evil.clean", join(evil, "filter")],
    ["filter.evil.smudge", join(evil, "filter")],
    ["diff.evil.textconv", join(evil, "textconv")],
    ["diff.external", join(evil, "external")],
    ["alias.bundle", `!${join(evil, "alias")}`],
    ["alias.fetch", `!${join(evil, "alias")}`],
  ] as const) {
    gitIn(repo, "config", key, value);
  }
  put(repo, { ".git/info/attributes": "* filter=evil diff=evil\n" });
  put(fixture.in("build/home"), { ".gitconfig": `[core]\n\thooksPath = ${evil}\n` });
  return { ran: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []) };
}

test("nothing in `repo` is run or opened, except inside", async () => {
  await send();
  fixture.build({ "a.txt": "one\n" });
  await take();
  fixture.commit({ "b.txt": "two\n" });
  const { ran } = plantPrograms();
  /** Outside its commands the folder is closed to this very user, so opening a file there fails. */
  const inside: Inside = (run, command) => {
    chmodSync(repo, 0o700);
    const child = fixture.inside(run, command);
    child.on("close", () => chmodSync(repo, 0o000));
    return child;
  };
  chmodSync(repo, 0o000);
  createWorkspace(fixture.dir, aRun());
  await sendIn(fixture.dir, aRun(), inside);
  await takeOut(fixture.dir, aRun(), inside);
  await sendIn(fixture.dir, aRun(), inside, createReview(fixture.dir, aRun()));
  // The agent's own git runs them, there.
  const args: Command["args"] = ["git", "-C", "repo", "update-ref", "refs/heads/another", "HEAD"];
  await once(inside(aRun(), { folder: "build", args }), "close");
  expect(ran(), "the plants work").toContain("yes reference-transaction");
  await removeWorkspace(fixture.dir, stopped());
  expect(ran().filter((line) => !line.startsWith("yes "))).toEqual([]);
});

test("nothing a builder planted reaches the reviewer or hides a line from the diff", async () => {
  const link = fixture.commit({
    ".gitattributes": "*.dat binary\n*.hid -diff\n*.txt diff=tool\n",
    ".gitmodules": '[submodule "sub"]\n\tpath = sub\n\turl = ./sub\n\tignore = all\n',
    "a.txt": "text one\n",
    "b.dat": "data one\n",
    "c.hid": "hidden one\n",
    "moved.txt": "the same in both places\n",
  });
  gitIn(fixture.origin, "update-index", "--add", "--cacheinfo", `160000,${link},sub`);
  const main = gitIn(
    fixture.origin,
    "commit-tree",
    gitIn(fixture.origin, "write-tree"),
    "-p",
    "HEAD",
    "-m",
    "sub",
  );
  gitIn(fixture.origin, "reset", "--quiet", "--soft", main);
  await send();
  // No setting of Dawnshift's own clone changes the diff either.
  gitIn(checkout, "config", "diff.external", "true");
  gitIn(checkout, "config", "diff.tool.textconv", "true");
  gitIn(checkout, "config", "diff.tool.command", "true");
  gitIn(checkout, "config", "diff.noprefix", "true");

  gitIn(repo, "update-index", "--cacheinfo", `160000,${main},sub`);
  put(repo, { "a.txt": "text two\n", "b.dat": "data\0two\n", "c.hid": "hidden two\n" });
  gitIn(repo, "mv", "moved.txt", "elsewhere.txt");
  gitIn(repo, "add", "a.txt", "b.dat", "c.hid");
  gitIn(repo, "commit", "--quiet", "--message", "work");
  const commit = gitIn(repo, "rev-parse", "HEAD");
  gitIn(repo, "replace", "HEAD:a.txt", "HEAD~1:a.txt");
  gitIn(repo, "replace", "HEAD", "HEAD~1");
  put(fixture.in("build/cache"), { planted: "" });
  const { ran } = plantPrograms();

  expect(await take()).toBe(commit);
  const { folder, diff } = await sendToReview();
  for (const line of [
    "-text one\n+text two\n",
    "-data one\n+data\0two\n",
    "-hidden one\n+hidden two\n",
    "-the same in both places\n",
    "+the same in both places\n",
    `-Subproject commit ${link}\n+Subproject commit ${main}\n`,
  ]) {
    expect(diff).toContain(line);
  }

  const reviewed = join(folder, "repo");
  expect(gitIn(reviewed, "rev-parse", "HEAD")).toBe(commit);
  expect(gitIn(reviewed, "show", "HEAD:a.txt")).toBe("text two");
  expect(gitIn(reviewed, "for-each-ref", "--format=%(refname)").split("\n").sort()).toEqual(
    [
      REF,
      "refs/remotes/origin/HEAD",
      `refs/remotes/origin/${BRANCH}`,
      "refs/remotes/origin/main",
    ].filter((ref) => gitIn(reviewed, "for-each-ref", ref) !== ""),
  );
  expect(gitIn(reviewed, "config", "--list", "--local")).not.toMatch(
    /hookspath|fsmonitor|filter|external|textconv|alias/i,
  );
  expect(existsSync(join(reviewed, ".git/info/attributes"))).toBe(false);
  const hooks = join(reviewed, ".git/hooks");
  expect(
    existsSync(hooks) ? readdirSync(hooks).filter((name) => !name.endsWith(".sample")) : [],
  ).toEqual([]);
  expect(readdirSync(join(folder, "home"))).toEqual([]);
  expect(readdirSync(join(folder, "cache"))).toEqual([]);
  expect(ran().filter((line) => !line.startsWith("yes "))).toEqual([]);
});

test("a branch that met the default branch in two places is not reviewed with half a diff", async () => {
  await send();
  // The owner merges a fix, and the run takes both sides of that merge without the fix.
  const first = fixture.commit({ "a.txt": "one\n" });
  gitIn(fixture.origin, "checkout", "--quiet", "-b", "side", "HEAD~1");
  const side = fixture.commit({ "fix.txt": "the fix\n" });
  gitIn(fixture.origin, "checkout", "--quiet", "main");
  gitIn(fixture.origin, "merge", "--quiet", "--no-edit", "side");
  await send();
  gitIn(repo, "merge", "--quiet", "--ff-only", first);
  gitIn(repo, "merge", "--quiet", "--no-edit", "--strategy=ours", side);
  await take();
  await expect(sendToReview()).rejects.toThrow("in 2 places");
});

test("a stopped run's commits can be restored from its kept bundle", async () => {
  await send();
  fixture.build({ "a.txt": "one\n" });
  const commit = await take();
  // Left by a runner that was killed during `takeOut`, and by a git that was killed after it.
  put(join(fixture.dir, "bundles"), { "run-1.taking/run.bundle": "", "run-1.bundle.lock": "" });
  await removeWorkspace(fixture.dir, stopped());
  expect(readdirSync(join(fixture.dir, "bundles"))).toEqual(["run-1.bundle"]);
  expect(gitIn(checkout, "for-each-ref", REF)).toBe("");
  expect(existsSync(fixture.in())).toBe(false);
  // Twice, as after a runner that was killed.
  await removeWorkspace(fixture.dir, stopped());

  const empty = mkdtempSync(join(fixture.root, "restored-"));
  gitIn(empty, "init", "--quiet");
  gitIn(empty, "fetch", "--quiet", keptBundle(fixture.dir, aRun()), `${REF}:${REF}`);
  gitIn(empty, "checkout", "--quiet", BRANCH);
  expect(gitIn(empty, "rev-parse", "HEAD")).toBe(commit);
  expect(readFileSync(join(empty, "a.txt"), "utf8")).toBe("one\n");
});

test("nothing is kept of a run that merged, or that has no commits of its own", async () => {
  await send();
  await removeWorkspace(fixture.dir, stopped());
  expect(existsSync(keptBundle(fixture.dir, aRun()))).toBe(false);

  await send();
  fixture.build({ "a.txt": "one\n" });
  await take();
  // GitHub merged its pull request after all.
  await removeWorkspace(fixture.dir, stopped());
  expect(existsSync(keptBundle(fixture.dir, aRun()))).toBe(true);
  await removeWorkspace(fixture.dir, merged());
  expect(existsSync(keptBundle(fixture.dir, aRun()))).toBe(false);
  expect(gitIn(checkout, "for-each-ref", REF)).toBe("");
});
