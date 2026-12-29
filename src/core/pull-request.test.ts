import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { pullRequestsOf } from "./pull-request.ts";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dawnshift-pulls-"));
});

afterEach(() => rmSync(dir, { recursive: true }));

const describeProject = (repo: unknown) =>
  writeFileSync(join(dir, "projects.json"), JSON.stringify([{ id: "example", repo }]));

test("a project on GitHub has an address for its pull requests, however git gets there", () => {
  for (const repo of [
    "https://github.com/owner/name",
    "https://github.com/owner/name.git",
    "https://github.com/owner/name/",
    "git@github.com:owner/name.git",
    "ssh://git@github.com/owner/name.git",
  ]) {
    describeProject(repo);
    expect(pullRequestsOf(dir, "example"), repo).toBe("https://github.com/owner/name/pull/");
  }
  describeProject("https://github.com/owner/na.me.git");
  expect(pullRequestsOf(dir, "example")).toBe("https://github.com/owner/na.me/pull/");
});

test("any other project has none, and neither has one that is not described", () => {
  expect(pullRequestsOf(dir, "example")).toBeNull();
  for (const repo of [
    "/a/folder/github.com/owner/name",
    "https://example.com/owner/name",
    "https://example.com/github.com/owner/name",
    "https://github.com.example.com/owner/name",
    "https://github.com/owner",
    "https://github.com/owner/name/more",
    7,
  ]) {
    describeProject(repo);
    expect(pullRequestsOf(dir, "example"), String(repo)).toBeNull();
  }
  describeProject("https://github.com/owner/name");
  expect(pullRequestsOf(dir, "other")).toBeNull();
  writeFileSync(join(dir, "projects.json"), "not JSON");
  expect(pullRequestsOf(dir, "example")).toBeNull();
});
