import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { Stage, Status } from "./contract.ts";
import { type Db, openDb, write } from "./db/open.ts";
import { openRun, readRun, runToShow } from "./runs.ts";

let dir: string;
let db: Db;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dawnshift-runs-"));
  db = openDb(join(dir, "test.db"), "normal");
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true });
});

/** Saves a run as the engine does not: by hand, so that the database is what may refuse it. */
function insert(columns: Record<string, string | number | null> = {}): number {
  const row = {
    project_id: "example",
    feature_id: "F1.1",
    feature_title: "One",
    feature_body: "text",
    stage: "build",
    status: "running",
    started_at: 1,
    ...columns,
  };
  const names = Object.keys(row);
  const sql = `INSERT INTO runs (${names}) VALUES (${names.map((name) => `@${name}`)})`;
  return write(db, () => Number(db.prepare(sql).run(row).lastInsertRowid));
}

test("the database allows one open run, whatever its status or feature, and any number that ended", () => {
  insert({ status: "merged", ended_at: 2 });
  insert({ status: "stopped", ended_at: 2 });
  insert({ status: "stopped", ended_at: 2 });
  insert({ status: "stuck", reason: "no access" });
  for (const status of ["running", "waiting_answer"]) {
    expect(() => insert({ status, feature_id: "F1.2", project_id: "other" })).toThrow("UNIQUE");
  }
  expect(openRun(db)).toMatchObject({ id: 4, status: "stuck" });
});

test("the database refuses a row that says two things at once", () => {
  for (const columns of [
    { status: "merged" },
    { status: "running", ended_at: 2 },
    { status: "waiting_usage" },
    { status: "stuck" },
    { status: "resting" },
    { stage: "lunch" },
  ]) {
    expect(() => insert(columns), JSON.stringify(columns)).toThrow("CHECK");
  }
});

test("the database knows the stages and statuses of the contract", () => {
  for (const stage of Stage.options) insert({ stage, status: "stopped", ended_at: 2 });
  for (const status of Status.options) {
    const ended_at = status === "stopped" || status === "merged" ? 2 : null;
    const id = insert({ status, ended_at, resume_at: 3, reason: "why" });
    write(db, () => db.prepare("DELETE FROM runs WHERE id = ?").run(id));
  }
});

test("reads a run with its own events, oldest first, and nothing for one that is not there", () => {
  const first = insert({ status: "stopped", ended_at: 2 });
  const second = insert();
  write(db, () => {
    const save = db.prepare(
      "INSERT INTO run_events (run_id, at, stage, kind, text) VALUES (?, ?, 'build', 'note', ?)",
    );
    save.run(second, 9, "one");
    save.run(first, 5, "another run's");
    save.run(second, 8, "two");
  });
  expect(readRun(db, second)).toMatchObject({
    run: { id: second, feature_id: "F1.1", attempts: 0, sent_back: 0, reason: null },
    events: [{ text: "one" }, { text: "two" }],
  });
  expect(readRun(db, 99)).toBeUndefined();
});

test("the run to show is the open one, else the latest, else none", () => {
  expect(runToShow(db)).toBeUndefined();
  insert({ status: "merged", ended_at: 5 });
  insert({ status: "stopped", ended_at: 2 });
  expect(runToShow(db)).toBe(2);
  insert({ status: "stuck", reason: "no access" });
  insert({ status: "stopped", ended_at: 9 });
  expect(runToShow(db)).toBe(3);
});
