import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { clock } from "./clock.ts";
import { type Db, openDb } from "./db/open.ts";
import { beat, runnerAlive } from "./runner-status.ts";

const START = 1_800_000_000_000;
let dir: string;
let db: Db;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dawnshift-status-"));
  db = openDb(join(dir, "dawnshift.db"), "normal");
});

afterEach(() => {
  vi.restoreAllMocks();
  db.close();
  rmSync(dir, { recursive: true });
});

function at(seconds: number): void {
  vi.spyOn(clock, "now").mockReturnValue(START + seconds * 1000);
}

const signals = () =>
  db.prepare("SELECT count(*) FROM changes WHERE topic = 'runner'").pluck().get();

test("the runner is alive until 30 seconds after its last heartbeat", () => {
  at(0);
  expect(runnerAlive(db)).toBe(false);
  beat(db, "1");
  expect(runnerAlive(db)).toBe(true);
  at(30);
  expect(runnerAlive(db)).toBe(true);
  at(31);
  expect(runnerAlive(db)).toBe(false);
  beat(db, "1");
  expect(runnerAlive(db)).toBe(true);
});

test("a heartbeat signals when the runner appears, returns or has a new version", () => {
  at(0);
  beat(db, "1");
  expect(signals()).toBe(1);
  at(5);
  beat(db, "1");
  expect(signals()).toBe(1);
  at(10);
  beat(db, "2");
  expect(signals()).toBe(2);
  at(50);
  beat(db, "2");
  expect(signals()).toBe(3);
});
