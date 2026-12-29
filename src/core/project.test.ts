import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { clock } from "./clock.ts";
import type { Feature } from "./contract.ts";
import { type Db, openDb, write } from "./db/open.ts";
import { saveFeatures } from "./features.ts";
import { currentProject, projectsPath, readOverview } from "./project.ts";

let dir: string;
let db: Db;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dawnshift-overview-"));
  db = openDb(join(dir, "dawnshift.db"), "normal");
});

afterEach(() => {
  vi.restoreAllMocks();
  db.close();
  rmSync(dir, { recursive: true });
});

test("the current project is the one in projects.json", () => {
  expect(currentProject(dir)).toBeUndefined();
  writeFileSync(projectsPath(dir), JSON.stringify([{ id: "example", name: "Example", repo: "x" }]));
  expect(currentProject(dir)).toEqual({ id: "example", name: "Example" });
  writeFileSync(projectsPath(dir), "[]");
  expect(() => currentProject(dir)).toThrow("projects.json");
});

const feature = (id: string, group: Feature["group"], body = ""): Feature => ({
  id,
  title: `Feature ${id}`,
  group,
  reason: group === "not_ready" ? "waits" : null,
  body,
});

test("the overview has what is ready with its text, and what is not with its reason", () => {
  vi.spyOn(clock, "now").mockReturnValue(1000);
  expect(readOverview(db, "example")).toEqual({
    now: 1000,
    list: null,
    readAt: null,
    reason: null,
    runs: [],
    openRun: null,
  });
  const header = "---\nid: F1.1\n---\n";
  saveFeatures(db, "example", {
    features: [
      feature("F1.1", "ready", `${header}\n# F1.1\n\n---\nText\n`),
      feature("F1.2", "ready", header.replaceAll("\n", "\r\n")),
      feature("F1.3", "ready", "no header\n---\nText"),
      feature("F1.4", "not_ready", "long"),
      feature("F1.5", "done", "long"),
    ],
  });
  vi.spyOn(clock, "now").mockReturnValue(5000);
  saveFeatures(db, "example", { reason: "no network" });
  expect(readOverview(db, "example")).toMatchObject({
    now: 5000,
    readAt: 1000,
    reason: "no network",
    list: {
      ready: [
        { id: "F1.1", title: "Feature F1.1", text: "\n# F1.1\n\n---\nText\n" },
        { id: "F1.2", title: "Feature F1.2", text: "" },
        { id: "F1.3", title: "Feature F1.3", text: "no header\n---\nText" },
      ],
      notReady: [{ id: "F1.4", title: "Feature F1.4", reason: "waits" }],
    },
  });
});

test("the overview has the project's runs, newest first, and the open run of any project", () => {
  write(db, () => {
    const add = db.prepare(
      `INSERT INTO runs
         (project_id, feature_id, feature_title, feature_body, stage, status, started_at, ended_at)
       VALUES (?, ?, 'Title', 'long', 'build', ?, 1, ?)`,
    );
    add.run("example", "F1.1", "stopped", 2);
    add.run("example", "F1.1", "merged", 3);
    add.run("other", "F9.9", "running", null);
  });
  const { runs, openRun } = readOverview(db, "example");
  expect(runs.map(({ id, status }) => [id, status])).toEqual([
    [2, "merged"],
    [1, "stopped"],
  ]);
  expect(runs[0]).not.toHaveProperty("feature_body");
  expect(openRun).toEqual({ id: 3, feature_id: "F9.9", feature_title: "Title" });
});

test("a feature that merged after the list was read is not ready", () => {
  const add = (project: string, id: string, status: string, endedAt: number) =>
    write(db, () =>
      db
        .prepare(
          `INSERT INTO runs
             (project_id, feature_id, feature_title, feature_body, stage, status, started_at, ended_at)
           VALUES (?, ?, 'Title', '', 'merge', ?, 1, ?)`,
        )
        .run(project, id, status, endedAt),
    );
  const ready = () => readOverview(db, "example").list?.ready.map(({ id }) => id);
  const features = ["F1.1", "F1.2", "F1.3", "F1.4"].map((id) => feature(id, "ready"));
  saveFeatures(db, "example", { features, readAt: 1000 });
  add("example", "F1.1", "merged", 1001);
  add("example", "F1.2", "stopped", 1001);
  add("other", "F1.3", "merged", 1001);
  add("example", "F1.4", "merged", 1000);
  expect(ready()).toEqual(["F1.2", "F1.3", "F1.4"]);
  // A list from after the merge knows better.
  saveFeatures(db, "example", { features, readAt: 1001 });
  expect(ready()).toEqual(["F1.1", "F1.2", "F1.3", "F1.4"]);
});

test("the overview names what is done, also when it merged after the list was read", () => {
  const features = [feature("F1.1", "done"), feature("F1.2", "ready"), feature("F1.3", "ready")];
  saveFeatures(db, "example", { features, readAt: 1000 });
  write(db, () =>
    db
      .prepare(
        `INSERT INTO runs
           (project_id, feature_id, feature_title, feature_body, stage, status, started_at, ended_at)
         VALUES ('example', 'F1.2', 'Title', '', 'merge', 'merged', 1, 1001)`,
      )
      .run(),
  );
  expect(readOverview(db, "example").list?.done.toSorted()).toEqual(["F1.1", "F1.2"]);
});
