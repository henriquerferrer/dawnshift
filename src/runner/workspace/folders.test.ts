import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { put } from "../projects/fixture.ts";
import { aRun, merged, stopped, WorkFixture } from "./fixture.ts";
import { branchOf, createReview, createWorkspace, removeWorkspace } from "./folders.ts";

vi.setConfig({ testTimeout: 60_000 });

let fixture: WorkFixture;
let outside: string;

beforeEach(() => {
  fixture = new WorkFixture();
  outside = join(fixture.root, "outside");
  put(outside, { "mine.txt": "keep", "folder/mine.txt": "keep" });
});

afterEach(() => fixture.remove());

const create = (run = aRun()) => createWorkspace(fixture.dir, run);
const review = (run = aRun()) => createReview(fixture.dir, run);
const remove = (run = stopped()) => removeWorkspace(fixture.dir, run);

test("a run has its own folders in the work folder, for the owner only", () => {
  expect(create()).toBe(join(fixture.work, "example/run-1"));
  expect(readdirSync(fixture.in()).sort()).toEqual(["build", "in", "out", "owner"]);
  expect(readdirSync(fixture.in("build")).sort()).toEqual(["cache", "home", "repo"]);
  for (const path of [fixture.work, fixture.in(), fixture.in("build/repo"), fixture.in("out")]) {
    expect(statSync(path).mode & 0o777).toBe(0o700);
  }
});

test("creating it again, as after a crash, keeps uncommitted files and adds what is missing", () => {
  create();
  put(fixture.in(), { "build/repo/new.txt": "not committed" });
  rmSync(fixture.in("out"), { recursive: true });
  expect(create()).toBe(fixture.in());
  expect(readFileSync(fixture.in("build/repo/new.txt"), "utf8")).toBe("not committed");
  expect(existsSync(fixture.in("out"))).toBe(true);
});

test("each review has new, empty folders", () => {
  create();
  put(fixture.in(), { "build/repo/a": "", "build/home/a": "", "build/cache/a": "" });
  for (const name of ["review-1", "review-2", "review-3"]) {
    expect(review()).toBe(name);
    expect(readdirSync(fixture.in(name)).sort()).toEqual(["cache", "home", "repo"]);
    for (const folder of ["cache", "home", "repo"]) {
      expect(readdirSync(fixture.in(name, folder))).toEqual([]);
      put(fixture.in(name, folder), { "left-behind": "" });
    }
  }
});

test.each([
  "F1/../../../../outside",
  "..",
  "../../outside",
  ".hidden",
  "F1.1 with a space",
  "F1..1",
  "a.lock",
  "-F1",
  "F1~^:?*[\\@{x}",
  "é\u0000\n",
  "x".repeat(400),
  "",
])("the feature id %j gives a valid branch and no path outside the work folder", (feature_id) => {
  const run = aRun({ feature_id });
  const branch = branchOf(run);
  expect(branch).toMatch(/^dawnshift\/[^/]*-run-1$/);
  expect(branch.length).toBeLessThan(200);
  execFileSync("git", ["check-ref-format", "--branch", branch]);
  const before = readdirSync(fixture.root).sort();
  expect(realpathSync(create(run))).toBe(fixture.in());
  expect(readdirSync(fixture.root).sort()).toEqual([...before, "work"].sort());
});

test("an ordinary feature id is in the branch as it is", () => {
  expect(branchOf(aRun({ feature_id: "F1.25", id: 12 }))).toBe("dawnshift/F1.25-run-12");
});

test.each([
  "",
  "run-1",
  "run-1/in",
  "run-1/out",
  "run-1/build",
  "run-1/build/repo",
  "run-1/review-1",
])("refuses a workspace that a link at %j leads elsewhere, and leaves that place alone", (name) => {
  create();
  review();
  const path = join(fixture.work, "example", name);
  rmSync(path, { recursive: true });
  symlinkSync(outside, path);
  if (name === "run-1/review-1") expect(review()).toBe("review-2");
  else expect(() => create()).toThrow(`${path} is not a folder`);
  expect(readdirSync(outside).sort()).toEqual(["folder", "mine.txt"]);
});

test("a link to a place that does not exist is refused too", () => {
  create();
  rmSync(fixture.in("out"), { recursive: true });
  symlinkSync(join(outside, "new"), fixture.in("out"));
  expect(() => create()).toThrow("is not a folder");
  expect(existsSync(join(outside, "new"))).toBe(false);
});

test("the work folder itself may be a link, as to another disk", () => {
  const disk = join(fixture.root, "disk");
  mkdirSync(disk);
  symlinkSync(disk, fixture.work);
  expect(create()).toBe(join(disk, "example/run-1"));
});

test("the work folder is apart from the data folder, also through a link", () => {
  symlinkSync(fixture.dir, join(fixture.root, "link"));
  for (const workDir of [
    fixture.dir,
    join(fixture.dir, "work"),
    fixture.root,
    join(fixture.root, "link"),
    join(fixture.root, "link/work"),
  ]) {
    fixture.settings({ workDir });
    expect(() => create(), workDir).toThrow("has to be apart from the data folder");
  }
  expect(existsSync(join(fixture.root, "example"))).toBe(false);
});

test("a run of another project is refused", () => {
  expect(() => create(aRun({ project_id: "other" }))).toThrow("run 1 is of the project other");
});

test("the folder of another run with the same number is neither used nor removed", async () => {
  create();
  put(fixture.in(), { "build/repo/new.txt": "not committed" });
  const other = aRun({ started_at: 5000 });
  expect(() => create(other)).toThrow("belongs to another run");
  await expect(remove(stopped(other))).rejects.toThrow("belongs to another run");
  expect(existsSync(fixture.in("build/repo/new.txt"))).toBe(true);
});

test("a runner that was killed before it noted whose the folder is leaves no obstacle", async () => {
  put(fixture.in(), { owner: "" });
  expect(create()).toBe(fixture.in());
  expect(() => create(aRun({ started_at: 5000 }))).toThrow("belongs to another run");
  await remove();
  put(fixture.in(), { owner: "" });
  await remove();
  expect(existsSync(fixture.in())).toBe(false);
});

test("a folder with work in it and no word of whose it is, is neither used nor removed", async () => {
  put(fixture.in(), { owner: "", "build/repo/new.txt": "not committed" });
  expect(() => create()).toThrow("belongs to another run");
  await expect(remove()).rejects.toThrow("belongs to another run");
  expect(existsSync(fixture.in("build/repo/new.txt"))).toBe(true);
});

test("removing follows no link out of the workspace", async () => {
  create();
  review();
  chmodSync(join(outside, "mine.txt"), 0o444);
  chmodSync(join(outside, "folder"), 0o555);
  for (const place of ["", "in", "out", "build", "build/repo", "build/home", "review-1"]) {
    symlinkSync(outside, fixture.in(place, "link-to-folder"));
    symlinkSync(join(outside, "mine.txt"), fixture.in(place, "link-to-file"));
    symlinkSync("nowhere", fixture.in(place, "link-to-nothing"));
  }
  rmSync(fixture.in("build/cache"), { recursive: true });
  symlinkSync(outside, fixture.in("build/cache"));
  await remove();
  expect(readdirSync(join(fixture.work, "example"))).toEqual([]);
  expect(readFileSync(join(outside, "mine.txt"), "utf8")).toBe("keep");
  expect(readFileSync(join(outside, "folder/mine.txt"), "utf8")).toBe("keep");
  expect(statSync(join(outside, "mine.txt")).mode & 0o777).toBe(0o444);
  expect(statSync(join(outside, "folder")).mode & 0o777).toBe(0o555);
  chmodSync(join(outside, "folder"), 0o755);
});

test("removing refuses a workspace that a link leads elsewhere", async () => {
  create();
  renameSync(join(fixture.work, "example"), join(outside, "example"));
  symlinkSync(join(outside, "example"), join(fixture.work, "example"));
  await expect(remove()).rejects.toThrow("is not a folder");
  expect(existsSync(join(outside, "example/run-1/build/repo"))).toBe(true);
});

test("removes folders that an agent made read-only, as Go does with its cache", async () => {
  create();
  put(fixture.in("build/cache"), { "mod/a/b.go": "", "closed/a": "" });
  chmodSync(fixture.in("build/cache/mod/a"), 0o555);
  chmodSync(fixture.in("build/cache/mod"), 0o555);
  chmodSync(fixture.in("build/cache/closed"), 0o000);
  await remove();
  expect(existsSync(fixture.in())).toBe(false);
});

test("removing twice, or a run that has no folders, does nothing", async () => {
  await remove();
  expect(existsSync(fixture.work)).toBe(false);
  create();
  await remove();
  await remove(merged());
  expect(existsSync(fixture.in())).toBe(false);
});

test("removing again while the first removal is at work does nothing either", async () => {
  create();
  await Promise.all([remove(), remove(), remove()]);
  expect(existsSync(fixture.in())).toBe(false);
});

test("an open run keeps its workspace", async () => {
  create();
  await expect(remove(aRun())).rejects.toThrow("run 1 is still open");
  expect(existsSync(fixture.in("build"))).toBe(true);
});
