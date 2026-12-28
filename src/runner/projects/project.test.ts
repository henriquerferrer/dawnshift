import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { Fixture } from "./fixture.ts";
import { readProject } from "./project.ts";

let fixture: Fixture;
beforeEach(() => {
  fixture = new Fixture();
});
afterEach(() => fixture.remove());

test("reads the one project, with its clone inside the data folder", () => {
  expect(readProject(fixture.dir)).toEqual({
    id: "example",
    name: "Example",
    repo: fixture.origin,
    defaultBranch: "main",
    checkout: join(fixture.dir, "checkouts/example"),
    allowedHosts: [],
  });
});

test("says so when there is no projects.json", () => {
  rmSync(join(fixture.dir, "projects.json"));
  expect(() => readProject(fixture.dir)).toThrow(/^cannot use .*projects\.json: .*ENOENT/);
});

test("refuses none and two", () => {
  for (const entries of [[], [fixture.project, fixture.project]]) {
    writeFileSync(join(fixture.dir, "projects.json"), JSON.stringify(entries));
    expect(() => readProject(fixture.dir)).toThrow(/^cannot use .*projects\.json/);
  }
});

test.each([
  ["the data folder itself", "."],
  ["a folder beside the data folder", "../origin"],
  ["a folder elsewhere", "/Users/owner/project"],
])("refuses a clone in %s", (_, checkout) => {
  fixture.describe({ checkout });
  expect(() => readProject(fixture.dir)).toThrow("is not inside the data folder");
});

test("refuses a clone that a link leads out of the data folder", () => {
  mkdirSync(join(fixture.dir, "checkouts"));
  symlinkSync(fixture.origin, join(fixture.dir, "checkouts/example"));
  expect(() => readProject(fixture.dir)).toThrow("is not inside the data folder");
  rmSync(join(fixture.dir, "checkouts"), { recursive: true });
  symlinkSync(fixture.root, join(fixture.dir, "checkouts"));
  expect(() => readProject(fixture.dir)).toThrow("is not inside the data folder");
});

test("refuses an address with a login in it, and does not repeat the login", () => {
  fixture.describe({ repo: "https://owner:hunter2@example.com/project.git" });
  expect(() => readProject(fixture.dir)).toThrow("has a login in it");
  expect(() => readProject(fixture.dir)).not.toThrow("hunter2");
});

test.each(["github.com", "api.github.com", "api.anthropic.com"])(
  "refuses %s as a host that agents may reach",
  (host) => {
    fixture.describe({ allowedHosts: ["registry.npmjs.org", host] });
    expect(() => readProject(fixture.dir)).toThrow(`${host} is never allowed`);
  },
);

test("refuses an allowed host that is not a plain host name", () => {
  fixture.describe({ allowedHosts: ["10.0.0.1"] });
  expect(() => readProject(fixture.dir)).toThrow("10.0.0.1 is not a host name");
});
