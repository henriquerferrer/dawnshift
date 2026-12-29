import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { clock } from "./clock.ts";
import type { Feature } from "./contract.ts";
import { type Db, openDb, write } from "./db/open.ts";
import { readFeatures, saveFeatures } from "./features.ts";

let dir: string;
let db: Db;
let now = 1_000_000;

const feature: Feature = { id: "F1.1", title: "One", group: "ready", reason: null, body: "text" };
const signals = () => db.prepare("SELECT topic, id FROM changes").all();

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dawnshift-features-"));
  db = openDb(join(dir, "test.db"), "normal");
  vi.spyOn(clock, "now").mockImplementation(() => now);
});

afterEach(() => {
  vi.restoreAllMocks();
  db.close();
  rmSync(dir, { recursive: true });
});

test("knows nothing of a project that was not read yet", () => {
  expect(readFeatures(db, "example")).toBeUndefined();
});

test("a failure keeps the last list and the time it was read", () => {
  saveFeatures(db, "example", { features: [feature] });
  const readAt = now;
  now += 60_000;
  saveFeatures(db, "example", { reason: "no network" });
  expect(readFeatures(db, "example")).toEqual({
    features: [feature],
    readAt,
    reason: "no network",
  });
  saveFeatures(db, "example", { features: [] });
  expect(readFeatures(db, "example")).toEqual({ features: [], readAt: now, reason: null });
});

test("with no earlier list, a failure gives the reason and no list", () => {
  saveFeatures(db, "example", { reason: "no network" });
  expect(readFeatures(db, "example")).toEqual({
    features: null,
    readAt: null,
    reason: "no network",
  });
});

test("signals once for each change of the list or the reason, and for nothing else", () => {
  const other = { ...feature, group: "not_ready", reason: "waits for F1.2" } as const;
  const steps: [string, Parameters<typeof saveFeatures>[2], number][] = [
    ["the first list", { features: [feature] }, 1],
    ["the same list", { features: [feature] }, 0],
    ["another list", { features: [other] }, 1],
    ["it starts failing", { reason: "no network" }, 1],
    ["it fails in the same way", { reason: "no network" }, 0],
    ["it fails in another way", { reason: "no such project" }, 1],
    ["it works again, with the same list", { features: [other] }, 1],
    ["and again", { features: [other] }, 0],
  ];
  let before = 0;
  for (const [step, result, expected] of steps) {
    now += 1000;
    saveFeatures(db, "example", result);
    expect(signals().length - before, step).toBe(expected);
    before = signals().length;
  }
  expect(new Set(signals().map((row) => JSON.stringify(row)))).toEqual(
    new Set(['{"topic":"project","id":"example"}']),
  );
});

test("signals the same list when a feature had merged since the last one", () => {
  saveFeatures(db, "example", { features: [feature] });
  now += 1000;
  write(db, () =>
    db
      .prepare(
        `INSERT INTO runs
           (project_id, feature_id, feature_title, feature_body, stage, status, started_at, ended_at)
         VALUES ('example', 'F1.1', 'One', '', 'merge', 'merged', 1, ?)`,
      )
      .run(now),
  );
  saveFeatures(db, "example", { features: [feature] });
  expect(signals()).toHaveLength(2);
  now += 1000;
  saveFeatures(db, "example", { features: [feature] });
  expect(signals(), "nothing merged since").toHaveLength(2);
});
