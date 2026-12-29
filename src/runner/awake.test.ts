import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { clock } from "../core/clock.ts";
import { Status } from "../core/contract.ts";
import { type Db, openDb, write } from "../core/db/open.ts";
import { databasePath } from "../core/settings.ts";
import { CAFFEINATE, KeepAwake } from "./awake.ts";

let dir: string;
let db: Db;
let awake: KeepAwake;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dawnshift-awake-"));
  db = openDb(databasePath(dir), "normal");
});
afterEach(() => {
  vi.restoreAllMocks();
  write(db, () => db.exec("DELETE FROM runs"));
  awake.look();
  db.close();
  rmSync(dir, { recursive: true });
});

const STANDS_IN = [process.execPath, "-e", "setInterval(() => {}, 1000)"] as const;

function setRun(status: Status): void {
  const ended = status === "stopped" || status === "merged" ? 2 : null;
  write(db, () => {
    db.exec("DELETE FROM runs");
    db.prepare(
      `INSERT INTO runs
         (project_id, feature_id, feature_title, feature_body, stage, resume_at, reason, started_at,
          status, ended_at)
       VALUES ('example', 'F1.1', 'x', '', 'build', 1, 'x', 1, ?, ?)`,
    ).run(status, ended);
  });
}

function running(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

test("one program keeps the Mac awake for as long as a run is open, whatever its status", async () => {
  awake = new KeepAwake(db, STANDS_IN);
  awake.look();
  expect(awake.pid).toBeUndefined();
  for (const status of Status.options) {
    setRun(status);
    awake.look();
    if (status === "stopped" || status === "merged") {
      expect(awake.pid, status).toBeUndefined();
      continue;
    }
    const pid = awake.pid as number;
    expect(running(pid), status).toBe(true);
    awake.look();
    expect(awake.pid).toBe(pid);
    setRun("merged");
    awake.look();
    expect(awake.pid).toBeUndefined();
    await expect.poll(() => running(pid), { timeout: 10_000 }).toBe(false);
  }
}, 60_000);

test("a program that ends by itself is started again, after a minute", async () => {
  setRun("running");
  let now = Date.now();
  vi.spyOn(clock, "now").mockImplementation(() => now);
  awake = new KeepAwake(db, STANDS_IN);
  awake.look();
  const first = awake.pid as number;
  process.kill(first);
  await expect.poll(() => awake.pid, { timeout: 10_000 }).toBeUndefined();
  awake.look();
  expect(awake.pid).toBeUndefined();
  now += 60_000;
  awake.look();
  expect(awake.pid).toBeDefined();
  expect(awake.pid).not.toBe(first);
}, 30_000);

test("a program that is not there is said, and the runner goes on", async () => {
  setRun("running");
  const said = vi.spyOn(console, "error").mockImplementation(() => {});
  awake = new KeepAwake(db, [join(dir, "nothing")]);
  awake.look();
  awake.look();
  await expect.poll(() => said.mock.calls.length, { timeout: 10_000 }).toBe(1);
  expect(said.mock.calls[0]?.[0]).toContain("cannot keep the Mac awake");
});

test("the real one watches this process, so that it ends when the runner is killed", () => {
  awake = new KeepAwake(db, STANDS_IN);
  expect(CAFFEINATE).toEqual(["/usr/bin/caffeinate", "-i", "-w", `${process.pid}`]);
});
