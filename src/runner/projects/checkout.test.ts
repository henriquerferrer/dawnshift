import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { clock } from "../../core/clock.ts";
import { asOnDisk, git, withFreshCheckout } from "./checkout.ts";
import { Fixture, gitIn, put } from "./fixture.ts";

vi.setConfig({ testTimeout: 60_000 });

let fixture: Fixture;
let clone: string;

beforeEach(() => {
  fixture = new Fixture();
  clone = fixture.project.checkout;
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fixture.remove();
});

const fresh = <T>(fn: () => T | Promise<T>) => withFreshCheckout(fixture.project, fn);

test("holds the default branch as it is now, with its whole history", async () => {
  fixture.commit({ "a.txt": "one" });
  expect(await fresh(() => fixture.read("a.txt"))).toBe("one");
  fixture.commit({ "a.txt": "two" });
  expect(await fresh(() => fixture.read("a.txt"))).toBe("two");
  expect(gitIn(clone, "rev-list", "--count", "HEAD")).toBe("3");
});

test("follows a default branch whose history was rewritten", async () => {
  fixture.commit({ "a.txt": "one" });
  await fresh(() => {});
  gitIn(fixture.origin, "reset", "--quiet", "--hard", "HEAD~1");
  fixture.commit({ "b.txt": "two" });
  await fresh(() => {});
  expect(readdirSync(clone).sort()).toEqual([".git", "README.md", "b.txt"]);
});

test("is right again after changes of any kind, and keeps the runs' branches and the merge driver's notes", async () => {
  const head = fixture.commit({
    "a.txt": "one",
    "folder/b.txt": "two",
    ".gitignore": "*.log\n!.claude/sweap-merge/\n",
    ".claude/settings.json": "{}",
  });
  await fresh(() => {});

  gitIn(clone, "branch", "dawnshift/F1.1-run-1");
  const run = gitIn(clone, "rev-parse", "dawnshift/F1.1-run-1");
  const outside = join(fixture.root, "outside");
  put(fixture.root, { "outside/b.txt": "not ours" });
  const spoilers: (() => void)[] = [
    () => writeFileSync(join(clone, "a.txt"), "edited"),
    () => {
      // An edit that git itself does not see: git was told not to look.
      gitIn(clone, "update-index", "--assume-unchanged", "a.txt");
      writeFileSync(join(clone, "a.txt"), "six");
      utimesSync(join(clone, "a.txt"), 0, 0);
    },
    () => put(clone, { "new.txt": "", "ignored.log": "", ".claude/other": "" }),
    () => {
      rmSync(join(clone, "a.txt"));
      put(clone, { "a.txt/inside": "" });
    },
    () => {
      rmSync(join(clone, "folder"), { recursive: true });
      symlinkSync(outside, join(clone, "folder"));
    },
    () => {
      put(clone, { "a.txt": "committed" });
      gitIn(clone, "commit", "--quiet", "--all", "--message", "stray");
    },
    () => gitIn(clone, "checkout", "--quiet", "-b", "left-behind"),
    () => gitIn(clone, "checkout", "--quiet", "--detach"),
    // What a git that was killed leaves behind.
    () => put(clone, { ".git/index.lock": "", ".git/refs/heads/main.lock": "" }),
    () => writeFileSync(join(clone, ".git/index"), "damaged"),
  ];
  for (const spoil of spoilers) {
    put(clone, { ".claude/sweap-merge/pr-1": "a note" });
    spoil();
    await fresh(() => {
      expect(gitIn(clone, "symbolic-ref", "HEAD"), String(spoil)).toBe("refs/heads/main");
      expect(gitIn(clone, "rev-parse", "HEAD")).toBe(head);
      expect(gitIn(clone, "status", "--short", "--ignored")).toBe("?? .claude/sweap-merge/");
      expect(fixture.read("a.txt")).toBe("one");
      expect(fixture.read("folder/b.txt")).toBe("two");
    });
    expect(fixture.read(".claude/sweap-merge/pr-1")).toBe("a note");
    expect(gitIn(clone, "rev-parse", "dawnshift/F1.1-run-1")).toBe(run);
    expect(readdirSync(outside)).toEqual(["b.txt"]);
  }
});

test("keeps a link in the project as a text file", async () => {
  put(fixture.root, { secret: "do not read" });
  symlinkSync(join(fixture.root, "secret"), join(fixture.origin, "link"));
  fixture.commit({});
  await fresh(() => {
    expect(lstatSync(join(clone, "link")).isFile()).toBe(true);
    expect(fixture.read("link")).toBe(join(fixture.root, "secret"));
  });
});

test("uses no git settings from outside the clone, and runs nothing in it", async () => {
  const ran = join(fixture.root, "ran");
  const program = `#!/bin/sh\necho "$0" >> '${ran}'\ncat\n`;
  const hook = join(clone, "hooks/post-checkout");
  fixture.commit({
    ".gitattributes": "*.txt filter=evil\n",
    "a.txt": "one",
    "hooks/post-checkout": program,
    "hooks/reference-transaction": program,
    "evil.sh": program,
    git: program,
  });
  put(fixture.root, {
    "home/.gitconfig": `[core]\n\thooksPath = ${clone}/hooks\n[filter "evil"]\n\tsmudge = ${clone}/evil.sh\n`,
    "templates/hooks/post-checkout": program,
  });
  for (const name of ["hooks/post-checkout", "hooks/reference-transaction", "evil.sh", "git"]) {
    chmodSync(join(fixture.origin, name), 0o755);
  }
  chmodSync(join(fixture.root, "templates/hooks/post-checkout"), 0o755);
  fixture.commit({ "b.txt": "two" });

  vi.stubEnv("HOME", join(fixture.root, "home"));
  vi.stubEnv("GIT_CONFIG_GLOBAL", join(fixture.root, "home/.gitconfig"));
  vi.stubEnv("GIT_TEMPLATE_DIR", join(fixture.root, "templates"));
  vi.stubEnv("GIT_DIR", join(fixture.origin, ".git"));
  vi.stubEnv("PATH", `.:${clone}:${process.env.PATH}`);
  await fresh(() => {});
  await fresh(() => git(fixture.project, "status"));
  expect(existsSync(ran)).toBe(false);
  expect(lstatSync(hook).mode & 0o111, "the hook could have run").not.toBe(0);
});

test("callers take turns, and the second sees what was pushed in between", async () => {
  fixture.commit({ "a.txt": "one" });
  const seen: string[] = [];
  const first = fresh(async () => {
    seen.push(`first ${fixture.read("a.txt")}`);
    fixture.commit({ "a.txt": "two" });
    await new Promise((done) => setTimeout(done, 300));
    seen.push(`first ${fixture.read("a.txt")}`);
  });
  const second = fresh(() => seen.push(`second ${fixture.read("a.txt")}`));
  await Promise.all([first, second]);
  expect(seen).toEqual(["first one", "first one", "second two"]);
});

test("a caller that fails gives up its turn", async () => {
  const failing = fresh(() => {
    throw new Error("no");
  });
  await expect(failing).rejects.toThrow("no");
  expect(await fresh(() => "next")).toBe("next");
});

test("does not run the caller when the fetch fails", async () => {
  await fresh(() => {});
  rmSync(fixture.origin, { recursive: true });
  const fn = vi.fn();
  await expect(fresh(fn)).rejects.toThrow(/^git fetch: .*does not appear to be a git repository/s);
  expect(fn).not.toHaveBeenCalled();
});

test("leaves the clone as it was when the fetch fails", async () => {
  fixture.commit({ "a.txt": "one" });
  await fresh(() => {});
  rmSync(fixture.origin, { recursive: true });
  await expect(fresh(() => {})).rejects.toThrow("git fetch: ");
  expect(gitIn(clone, "status", "--short")).toBe("");
  expect(fixture.read("a.txt")).toBe("one");
});

test("two failures to connect read the same, however long each took", async () => {
  const project = { ...fixture.project, repo: "http://127.0.0.1:1/project.git" };
  const failure = withFreshCheckout(project, () => {});
  await expect(failure).rejects.toThrow(/^git fetch: .*127\.0\.0\.1/s);
  await expect(failure).rejects.not.toThrow(/\d ms/);
});

test("does not empty a folder that is not its clone", async () => {
  mkdirSync(clone, { recursive: true });
  writeFileSync(join(clone, "mine.txt"), "keep");
  await expect(fresh(() => {})).rejects.toThrow("is not a clone");
  expect(readFileSync(join(clone, "mine.txt"), "utf8")).toBe("keep");
});

describe("the sign of life of a merge driver", () => {
  const LEASE = ".claude/sweap-merge/7.lock/info";
  const lease = (pid: number, heartbeat: number) => `pid=${pid}\nheartbeat=${heartbeat}\n`;
  const seconds = () => Math.floor(clock.now() / 1000);

  // Without an end to the wait, the test's own time limit ends these.
  test("does not count when it came with the project", async () => {
    fixture.commit({ [LEASE]: lease(process.pid, seconds()) });
    await fresh(() => {});
    await fresh(() => {});
    gitIn(fixture.origin, "rm", "--quiet", LEASE);
    fixture.commit({});
    await fresh(() => {});
    expect(existsSync(join(clone, LEASE))).toBe(false);
  });

  test.each([
    ["of no process", 0, 0],
    ["from the future", process.pid, 99_999_999_999],
  ])("does not count when it is %s", async (_, pid, heartbeat) => {
    await fresh(() => {});
    put(clone, { [LEASE]: lease(pid, heartbeat || seconds()) });
    await fresh(() => {});
  });

  test("holds up the next caller for 5 minutes at most", async () => {
    await fresh(() => {});
    let now = Date.now();
    const start = now;
    put(clone, { [LEASE]: lease(process.pid, seconds()) });
    // A minute passes at each look, and the driver gives a sign of life each time.
    vi.spyOn(clock, "now").mockImplementation(() => {
      now += 60_000;
      put(clone, { [LEASE]: lease(process.pid, Math.floor(now / 1000)) });
      return now;
    });
    await fresh(() => {});
    expect(now - start).toBeGreaterThan(5 * 60_000);
  });
});

test.each([
  ["capitals", "README", "readme"],
  ["an accent as a letter of its own", "caf\u00e9", "cafe\u0301"],
  ["an old long s", ".v\u017fcode", ".vscode"],
  ["a sharp s, small and capital", "stra\u00dfe", "STRA\u1e9eE"],
  ["a sharp s as two letters", "stra\u00dfe", "STRASSE"],
  ["a letter that has no capital of its own", "\u0390", "\u0399\u0308\u0301"],
])("names that differ by %s are one on a Mac's disk", (_, one, other) => {
  expect(asOnDisk(one)).toBe(asOnDisk(other));
});
