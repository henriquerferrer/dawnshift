import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { withFreshCheckout } from "../projects/checkout.ts";
import { auditRecord, Fixture, gitIn, item } from "../projects/fixture.ts";
import { lastMet } from "../workspace/commits.ts";
import { type Diff, mixedUp, ownerOnly, readDiff } from "./owner-only.ts";

vi.setConfig({ testTimeout: 60_000 });

const LINK = "120000";
const OWN = "roadmap/F1.1.md";
let fixture: Fixture;
/** The run's clone. Files are put into commits without the disk, which may not tell capitals apart. */
let clone: string;

/** Its CLAUDE.md is a link to AGENTS.md. */
beforeEach(() => {
  fixture = new Fixture();
  const { origin } = fixture;
  link(origin, "CLAUDE.md", "AGENTS.md");
  put(origin, "AGENTS.md", "Rules.\n");
  gitIn(origin, "commit", "--quiet", "--message", "links");
  gitIn(origin, "reset", "--quiet", "--hard");
  fixture.commit({ ...item("F1.1"), ...item("F1.2"), ".github/workflows/ci.yml": "on: push\n" });
  clone = mkdtempSync(join(fixture.root, "clone-"));
  gitIn(clone, "clone", "--quiet", "--branch", "main", origin, ".");
  gitIn(clone, "checkout", "--quiet", "-b", "run");
});

afterEach(() => fixture.remove());

/** Puts a file into the next commit. */
function put(repo: string, path: string, text: string, mode = "100644"): void {
  const file = join(fixture.root, "text");
  writeFileSync(file, text);
  const blob = gitIn(repo, "hash-object", "-w", "--no-filters", file);
  // On a Mac, git would write an accent that is a letter of its own in one way.
  const asGiven = ["-c", "core.precomposeunicode=false"];
  gitIn(repo, ...asGiven, "update-index", "--add", "--cacheinfo", `${mode},${blob},${path}`);
}
const link = (repo: string, path: string, target: string) => put(repo, path, target, LINK);
const drop = (repo: string, path: string) =>
  gitIn(repo, "update-index", "--force-remove", "--", path);
const commit = (repo: string) => gitIn(repo, "commit", "--quiet", "--message", "work");

/** The paths of the run's work that are refused as the owner's. */
const refused = async () => ownerOnly(await diff());
/** Each path that the run adds and that is refused for its place on the disk, with what is there. */
const mixUps = async () => mixedUp(await diff()).map(({ path, other }) => `${path} = ${other}`);

async function diff(): Promise<Diff> {
  const { project } = fixture;
  return withFreshCheckout(project, async () => {
    gitIn(project.checkout, "fetch", "--quiet", clone, "+run:run");
    const to = gitIn(project.checkout, "rev-parse", "run");
    const [from = "", ...others] = await lastMet(project, to);
    expect(others).toEqual([]);
    return readDiff(project, "F1.1", from, to);
  });
}

const own = (header: Record<string, string>) => item("F1.1", header)[OWN] as string;
const DONE = own({ status: "done" });

test("the work itself, the feature's own status, a recipe and a new note are allowed", async () => {
  put(clone, "src/app.ts", "code\n");
  put(clone, "justfile", "lint:\n");
  put(clone, "docs/github/claude.md.txt", "text\n");
  drop(clone, "README.md");
  put(clone, OWN, DONE);
  put(clone, "roadmap/discovered/a-note.md", "text\n");
  commit(clone);
  expect(await refused()).toEqual([]);
});

test.each([
  ".github/workflows/new.yml",
  "packages/one/.github/action.yml",
  ".claude/settings.json",
  "packages/one/.claude/skills/x/SKILL.md",
  ".vscode/tasks.json",
  ".devcontainer/devcontainer.json",
  ".husky/pre-commit",
  ".envrc",
  "packages/one/.envrc",
  ".mcp.json",
  "lefthook.yml",
  ".pre-commit-config.yaml",
  "packages/one/CLAUDE.md",
  "CLAUDE.local.md",
  // Other letters that are the same file on a Mac.
  ".GitHub/workflows/new.yml",
  "packages/one/claude.MD",
  ".v\u017fcode/tasks.json",
  ".git\u200chub/workflows/new.yml",
])("a new %s is refused", async (path) => {
  put(clone, path, "text\n");
  put(clone, "src/app.ts", "code\n");
  commit(clone);
  expect(await refused()).toEqual([path]);
});

test("a change, a removal, and a move onto or away from such a file are refused", async () => {
  put(clone, ".github/workflows/ci.yml", "on: never\n");
  commit(clone);
  expect(await refused(), "changed").toEqual([".github/workflows/ci.yml"]);
  drop(clone, ".github/workflows/ci.yml");
  commit(clone);
  expect(await refused(), "removed").toEqual([".github/workflows/ci.yml"]);
  put(clone, "ci.yml", "on: push\n");
  commit(clone);
  expect(await refused(), "moved away").toEqual([".github/workflows/ci.yml"]);
  drop(clone, "README.md");
  put(clone, ".envrc", "A project\n");
  commit(clone);
  expect(await refused(), "moved onto").toEqual([".envrc", ".github/workflows/ci.yml"]);
});

test("a link in the place of such a file or folder is refused", async () => {
  link(clone, ".claude", "elsewhere");
  link(clone, "packages/one/.mcp.json", "../two.json");
  link(clone, "docs/link", "../README.md");
  commit(clone);
  expect(await refused()).toEqual([".claude", "packages/one/.mcp.json"]);
});

test("a submodule in the place of such a folder is refused, though the project's settings hide it", async () => {
  const { origin } = fixture;
  const submodule = (repo: string, commit: string) =>
    gitIn(repo, "update-index", "--add", "--cacheinfo", `160000,${commit},.claude`);
  const [first = "", second = ""] = gitIn(origin, "rev-list", "--max-count=2", "main").split("\n");
  const settings = "\tpath = .claude\n\turl = ./claude\n\tignore = all\n";
  put(origin, ".gitmodules", `[submodule ".claude"]\n${settings}`);
  submodule(origin, first);
  commit(origin);
  gitIn(clone, "pull", "--quiet", "origin", "main");
  submodule(clone, second);
  gitIn(clone, "commit", "--quiet", "--allow-empty", "--message", "work");
  expect(await refused()).toEqual([".claude"]);
});

test("what such a file leads to since the owner made it a link is refused as well", async () => {
  const { origin } = fixture;
  put(clone, "docs/rules.md", "No rules.\n");
  commit(clone);
  expect(await refused(), "before").toEqual([]);
  link(origin, "packages/one/CLAUDE.md", "../../docs/rules.md");
  commit(origin);
  expect(await refused(), "after").toEqual(["docs/rules.md"]);
});

test("what such a file leads to through links is refused as well", async () => {
  const { origin } = fixture;
  link(origin, ".claude", "conf/tools");
  link(origin, "conf", "settings");
  link(origin, "settings/tools/hook.sh", "../../scripts/hook.sh");
  put(origin, "settings/other", "text\n");
  link(origin, ".envrc", "../outside");
  link(origin, "packages/one/.husky", "..");
  commit(origin);
  gitIn(clone, "pull", "--quiet", "origin", "main");
  put(clone, "settings/other", "changed\n");
  put(clone, "packages/two", "text\n");
  commit(clone);
  expect(await refused()).toEqual([]);

  put(clone, "AGENTS.md", "No rules.\n");
  put(clone, "settings/tools/settings.json", "{}\n");
  put(clone, "Scripts/hook.sh", "text\n");
  link(clone, "conf", "src");
  commit(clone);
  expect(await refused()).toEqual([
    "AGENTS.md",
    "Scripts/hook.sh",
    "conf",
    "settings/tools/settings.json",
  ]);
});

test("a file in the place of a folder that such a file leads into is refused", async () => {
  link(fixture.origin, ".vscode", "tools/editor");
  commit(fixture.origin);
  gitIn(clone, "pull", "--quiet", "origin", "main");
  link(clone, "tools", "src");
  commit(clone);
  expect(await refused()).toEqual(["tools"]);
});

test.each<[string, string, string]>([
  ["another feature's status", "roadmap/F1.2.md", DONE],
  ["a new feature", "roadmap/F1.3.md", "text\n"],
  [
    "an audit record",
    "roadmap/audits/F1.md",
    auditRecord("F1", "a", "b")["roadmap/audits/F1.md"] ?? "",
  ],
  ["an idea", "roadmap/ideas/one.md", "text\n"],
  ["a note in a folder of its own", "roadmap/discovered/audits/F1.md", "text\n"],
  ["the same file in other letters", "Roadmap/F1.1.md", DONE],
  ["a changed depends_on", OWN, own({ status: "done", depends_on: "[F1.2]" })],
  ["a changed depends_on alone", OWN, own({ depends_on: "[F1.2]" })],
  ["a changed acceptance line", OWN, DONE.replace("- it works", "- it is there")],
  ["a changed acceptance line alone", OWN, own({}).replace("- it works", "- it is there")],
  ["another status", OWN, own({ status: "dropped" })],
  ["a status with more in its line", OWN, own({ status: "done # and more" })],
  ["a second status", OWN, DONE.replace("status: done\n", "status: done\nstatus: todo\n")],
  ["a new blank line at the end", OWN, `${DONE}\n`],
])("in the backlog, %s is refused", async (_, path, text) => {
  put(clone, path, text);
  commit(clone);
  expect(await refused()).toEqual([path]);
});

test.each(["todo", "done"])(
  "with status %s, a line that looks like one further down is refused",
  async (status) => {
    const text = `${own({ status })}\nstatus: todo\n`;
    put(fixture.origin, OWN, text);
    commit(fixture.origin);
    gitIn(clone, "pull", "--quiet", "origin", "main");
    put(clone, OWN, text.replace(/todo\n$/, "done\n"));
    commit(clone);
    expect(await refused()).toEqual([OWN]);
  },
);

test("the feature's file cannot go, or become a link or a program, and nor can an old note change", async () => {
  put(fixture.origin, "roadmap/discovered/old.md", "text\n");
  commit(fixture.origin);
  gitIn(clone, "pull", "--quiet", "origin", "main");
  put(clone, OWN, DONE, "100755");
  put(clone, "roadmap/discovered/old.md", "changed\n");
  link(clone, "roadmap/discovered/link.md", "../F1.2.md");
  commit(clone);
  const notes = ["roadmap/discovered/link.md", "roadmap/discovered/old.md"];
  expect(await refused()).toEqual([OWN, ...notes]);
  link(clone, OWN, "F1.2.md");
  commit(clone);
  expect(await refused()).toEqual([OWN, ...notes]);
  drop(clone, OWN);
  commit(clone);
  expect(await refused()).toEqual([OWN, ...notes]);
});

test.each<[string, string]>([
  ["a link", LINK],
  ["a file", "100644"],
])("%s in the place of the backlog's folder, or of one around it, is refused", async (_, mode) => {
  put(clone, OWN, DONE);
  put(clone, "evil/F1.2.md", "text\n");
  put(clone, "Roadmap", "evil", mode);
  // Not the same names on any disk.
  put(clone, "road", "evil", mode);
  put(clone, "roadmap-2", "evil", mode);
  commit(clone);
  expect(await refused()).toEqual(["Roadmap"]);

  gitIn(clone, "reset", "--quiet", "--hard", "HEAD~1");
  put(fixture.origin, "CLAUDE.md", "backlog.dir: docs/plans\n");
  put(fixture.origin, "docs/plans/F1.1.md", own({}));
  commit(fixture.origin);
  gitIn(clone, "pull", "--quiet", "origin", "main");
  put(clone, "Docs", "evil", mode);
  put(clone, "docs/Plans", "evil", mode);
  put(clone, "Roadmap", "evil", mode);
  commit(clone);
  expect(await refused()).toEqual(["Docs", "docs/Plans"]);
});

test("when the backlog is the whole project, only the status and new notes are allowed", async () => {
  put(fixture.origin, "CLAUDE.md", "backlog.dir: .\n");
  put(fixture.origin, "F1.1.md", own({}));
  commit(fixture.origin);
  gitIn(clone, "pull", "--quiet", "origin", "main");
  put(clone, "F1.1.md", DONE);
  put(clone, "discovered/a-note.md", "text\n");
  commit(clone);
  expect(await refused()).toEqual([]);
  put(clone, "src/app.ts", "code\n");
  link(clone, "Discovered", "src");
  commit(clone);
  expect(await refused()).toEqual(["Discovered", "src/app.ts"]);
});

test("the backlog is where the project says it is", async () => {
  put(fixture.origin, "CLAUDE.md", "backlog.dir: docs/../plans\n");
  put(fixture.origin, "plans/F1.1.md", own({}));
  put(fixture.origin, "plans/F1.2.md", "text\n");
  commit(fixture.origin);
  gitIn(clone, "pull", "--quiet", "origin", "main");
  put(clone, "plans/F1.1.md", DONE);
  put(clone, "roadmap/F1.2.md", "text\n");
  commit(clone);
  expect(await refused()).toEqual([]);
  put(clone, "plans/F1.2.md", DONE);
  commit(clone);
  expect(await refused()).toEqual(["plans/F1.2.md"]);
});

/** What the owner does meanwhile: one of each kind that a run may not do. */
function byTheOwner(): string[] {
  const { origin } = fixture;
  put(origin, ".github/workflows/ci.yml", "on: [push, pull_request]\n");
  put(origin, "AGENTS.md", "More rules.\n");
  put(origin, "roadmap/F1.2.md", DONE);
  put(origin, "roadmap/audits/F0.md", "text\n");
  put(origin, OWN, own({ depends_on: "[F1.2]" }));
  commit(origin);
  return [".github/workflows/ci.yml", "AGENTS.md", OWN, "roadmap/F1.2.md", "roadmap/audits/F0.md"];
}

test("the same changes by the owner are allowed, before and after the run merges them in", async () => {
  put(clone, "src/app.ts", "code\n");
  commit(clone);
  const theirs = byTheOwner();
  expect(await refused(), "not merged in yet").toEqual([]);
  gitIn(clone, "pull", "--quiet", "--no-rebase", "--no-edit", "origin", "main");
  expect(await refused(), "merged in").toEqual([]);

  // A merge that keeps the run's own version takes them back.
  gitIn(clone, "reset", "--quiet", "--hard", "HEAD~1");
  gitIn(clone, "merge", "--quiet", "--strategy", "ours", "--no-edit", "origin/main");
  expect(await refused(), "merged in and undone").toEqual(theirs);
});

/** What is there, what the run adds, and what of that is refused. */
type Meeting = [string, there: string[], adds: string[], mixUps: string[]];
const NOTE = "roadmap/discovered/old-note.md";
const RULES = "packages/one/CLAUDE.md";
/** A name that ends in `@` is a link. */
function putAll(repo: string, paths: string[]): void {
  for (const path of paths) {
    if (path.endsWith("@")) link(repo, path.slice(0, -1), "elsewhere");
    else put(repo, path, "text\n");
  }
}

const refusedMeetings: Meeting[] = [
  [
    "a note in other capitals",
    [NOTE],
    ["roadmap/discovered/OLD-note.md"],
    [`roadmap/discovered/OLD-note.md = ${NOTE}`],
  ],
  ["a code file in other capitals", ["src/a.ts"], ["src/A.ts"], ["src/A.ts = src/a.ts"]],
  ["a file in a folder in other capitals", ["src/a.ts"], ["SRC/a.ts"], ["SRC/a.ts = src/a.ts"]],
  ["a link in other capitals", ["src/a.ts"], ["src/A.ts@"], ["src/A.ts = src/a.ts"]],
  ["a file in the place of a link", ["src/a.ts@"], ["src/A.ts"], ["src/A.ts = src/a.ts"]],
  [
    "an accent that is written the other way",
    ["src/caf\u00e9.ts"],
    ["src/cafe\u0301.ts"],
    ["src/cafe\u0301.ts = src/caf\u00e9.ts"],
  ],
  ["a link in the place of a folder", [RULES], ["Packages@"], ["Packages = packages/"]],
  ["a file in the place of a folder", [RULES], ["Packages"], ["Packages = packages/"]],
  [
    "a link in the place of a folder in a folder",
    [RULES],
    ["packages/One@"],
    ["packages/One = packages/one/"],
  ],
  ["a link in the place of a folder of code", ["src/a.ts"], ["Src@"], ["Src = src/"]],
  ["a file in the place of a folder of code", ["src/a.ts"], ["Src"], ["Src = src/"]],
  ["a link in the place of the backlog", [NOTE], ["Roadmap@"], ["Roadmap = roadmap/"]],
  [
    "a folder in the place of a code file",
    ["src/index.ts"],
    ["src/INDEX.ts/x.ts"],
    ["src/INDEX.ts/x.ts = src/index.ts"],
  ],
  [
    "a folder in the place of a note",
    [NOTE],
    ["roadmap/discovered/OLD-note.md/x/y.ts"],
    [`roadmap/discovered/OLD-note.md/x/y.ts = ${NOTE}`],
  ],
  [
    "a folder in the place of a link",
    ["src/tools@"],
    ["src/Tools/x.ts"],
    ["src/Tools/x.ts = src/tools"],
  ],
  [
    "one in the place of several",
    ["src/a.ts", "src/b/c.ts", "src/B/d.ts"],
    ["src/A.ts", "SRC/b"],
    ["SRC/b = src/B/", "SRC/b = src/b/", "src/A.ts = src/a.ts"],
  ],
];

test.each(refusedMeetings)("%s is refused as a mix-up", async (_, there, adds, expected) => {
  putAll(fixture.origin, there);
  commit(fixture.origin);
  putAll(clone, adds);
  commit(clone);
  expect(await mixUps(), "on the default branch as it is now").toEqual(expected);
  gitIn(clone, "reset", "--quiet", "--hard", "HEAD~1");
  gitIn(clone, "pull", "--quiet", "origin", "main");
  putAll(clone, adds);
  commit(clone);
  expect(await mixUps(), "in the run's commit").toEqual(expected);

  // What the owner removes meanwhile is still in the run's commit.
  for (const path of there) drop(fixture.origin, path.replace("@", ""));
  commit(fixture.origin);
  expect(await mixUps(), "in the run's commit alone").toEqual(expected);
});

test("two paths that the run adds itself are refused when a Mac would mix them up", async () => {
  putAll(clone, ["src/a.ts", "src/A.ts", "lib/x", "Lib@"]);
  commit(clone);
  expect(await mixUps()).toEqual([
    "Lib = lib/",
    "lib/x = Lib",
    "src/A.ts = src/a.ts",
    "src/a.ts = src/A.ts",
  ]);
});

test("a file where the default branch has a folder of the same name by now is refused", async () => {
  putAll(fixture.origin, ["src/tools/x.ts", "src/same.ts"]);
  commit(fixture.origin);
  putAll(clone, ["src/tools", "src/same.ts"]);
  commit(clone);
  expect(await mixUps()).toEqual(["src/tools = src/tools/"]);
});

test("a rename that changes only capitals, and what hides nothing, are allowed", async () => {
  putAll(fixture.origin, ["src/Button.tsx", "Parts/a.ts", "Parts/in/b.ts", "lib/x.ts", "lib/y"]);
  commit(fixture.origin);
  gitIn(clone, "pull", "--quiet", "origin", "main");
  for (const path of ["src/Button.tsx", "Parts/a.ts", "Parts/in/b.ts", "lib/y"]) drop(clone, path);
  putAll(clone, ["src/button.tsx", "parts/a.ts", "parts/In/b.ts", "Lib/new.ts", "lib/Y/z.ts"]);
  commit(clone);
  expect(await mixUps()).toEqual([]);
  // The owner puts another one in the place that the run left.
  putAll(fixture.origin, ["src/BUTTON.tsx", "Parts/new.ts"]);
  commit(fixture.origin);
  expect(await mixUps()).toEqual(["src/button.tsx = src/BUTTON.tsx"]);
});

test("names that the owner's own commits mix up are not the run's fault", async () => {
  putAll(fixture.origin, ["src/a.ts", "src/A.ts"]);
  commit(fixture.origin);
  put(clone, "src/app.ts", "code\n");
  commit(clone);
  expect(await mixUps(), "not merged in yet").toEqual([]);
  gitIn(clone, "pull", "--quiet", "--no-rebase", "--no-edit", "origin", "main");
  put(clone, "src/a.ts", "changed\n");
  commit(clone);
  expect(await mixUps(), "merged in and changed").toEqual([]);
});
