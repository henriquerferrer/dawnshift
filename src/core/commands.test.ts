import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { clock } from "./clock.ts";
import {
  answerCommand,
  claimCommand,
  readAnswer,
  recoverCommands,
  sendCommand,
  settleCommand,
  withdrawCommand,
} from "./commands.ts";
import { type Db, openDb } from "./db/open.ts";
import { Worker } from "./two-processes.ts";

const START = 1_800_000_000_000;
let dir: string;
let path: string;
let db: Db;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dawnshift-commands-"));
  path = join(dir, "dawnshift.db");
  db = openDb(path, "normal");
});

afterEach(() => {
  vi.restoreAllMocks();
  db.close();
  rmSync(dir, { recursive: true });
});

function at(seconds: number): void {
  vi.spyOn(clock, "now").mockReturnValue(START + seconds * 1000);
}

const signals = () => db.prepare("SELECT topic, id FROM changes ORDER BY seq").all();

test("a command is claimed once, answered once, and its answer is signalled", () => {
  const id = sendCommand(db, "start", { featureId: "F1" });
  expect(claimCommand(db)).toEqual({ id, kind: "start", payload: { featureId: "F1" } });
  expect(claimCommand(db)).toBeUndefined();
  expect(readAnswer(db, id)).toBeUndefined();
  expect(signals()).toEqual([]);

  answerCommand(db, id, { ok: true, result: { run: 3 } });
  answerCommand(db, id, { ok: false, reason: "too late" });
  expect(readAnswer(db, id)).toEqual({ ok: true, result: { run: 3 } });
  expect(signals()).toEqual([{ topic: "command", id: String(id) }]);
});

test("commands are claimed in the order they were sent", () => {
  const ids = ["a", "b", "c"].map((kind) => sendCommand(db, kind));
  expect(ids.map(() => claimCommand(db)?.id)).toEqual(ids);
});

test("a withdrawn command is not claimed, and a claimed one is not withdrawn", () => {
  const withdrawn = sendCommand(db, "start");
  expect(withdrawCommand(db, withdrawn)).toBe(true);
  expect(withdrawCommand(db, withdrawn)).toBe(false);
  expect(claimCommand(db)).toBeUndefined();

  const claimed = sendCommand(db, "start");
  claimCommand(db);
  expect(withdrawCommand(db, claimed)).toBe(false);
  answerCommand(db, claimed, { ok: true, result: null });
  expect(withdrawCommand(db, claimed)).toBe(false);
  expect(withdrawCommand(db, 999)).toBe(false);
});

test("settling takes a command back, or says what became of it, however often it is asked", () => {
  const open = sendCommand(db, "start");
  expect(settleCommand(db, open)).toBe("withdrawn");
  expect(settleCommand(db, open)).toBe("withdrawn");
  expect(claimCommand(db)).toBeUndefined();

  const claimed = sendCommand(db, "start");
  claimCommand(db);
  expect(settleCommand(db, claimed)).toBeUndefined();
  answerCommand(db, claimed, { ok: true, result: { id: 1 } });
  expect(settleCommand(db, claimed)).toEqual({ ok: true, result: { id: 1 } });
});

test("with two processes claiming at the same moment, one gets the command", async () => {
  const workers = await Promise.all([Worker.start(path), Worker.start(path)]);
  try {
    for (let round = 0; round < 100; round++) {
      const id = sendCommand(db, "start");
      const at = Date.now() + 5;
      const claims = await Promise.all(workers.map((worker) => worker.ask({ do: "claim", at })));
      expect(claims.map(({ done }) => done).toSorted(), `round ${round}`).toEqual([id, null]);
    }
  } finally {
    await Promise.all(workers.map((worker) => worker.stop()));
  }
}, 60_000);

test("withdrawing and claiming at the same moment, exactly one succeeds", async () => {
  const [one, two] = await Promise.all([Worker.start(path), Worker.start(path)]);
  try {
    for (let round = 0; round < 100; round++) {
      const id = sendCommand(db, "start");
      const at = Date.now() + 5;
      const [claim, withdrawal] = await Promise.all([
        one.ask({ do: "claim", at }),
        two.ask({ do: "withdraw", id, at }),
      ]);
      expect([claim.done === id, withdrawal.done].toSorted(), `round ${round}`).toEqual([
        false,
        true,
      ]);
    }
  } finally {
    await Promise.all([one.stop(), two.stop()]);
  }
}, 60_000);

test("a command left for 61 seconds is refused as expired, and a stop is not", () => {
  at(0);
  const start = sendCommand(db, "start");
  const stop = sendCommand(db, "stop", { id: 3 });
  at(61);
  expect(claimCommand(db)).toEqual({ id: stop, kind: "stop", payload: { id: 3 } });
  expect(claimCommand(db)).toBeUndefined();
  expect(readAnswer(db, start)).toEqual({ ok: false, reason: "expired, try again" });
  expect(readAnswer(db, stop)).toBeUndefined();
  expect(signals()).toEqual([{ topic: "command", id: String(start) }]);
  expect(withdrawCommand(db, start)).toBe(false);
});

test("a command left for 59 seconds is still claimed", () => {
  at(0);
  const id = sendCommand(db, "start");
  at(59);
  expect(claimCommand(db)?.id).toBe(id);
});

test("recovery puts a claimed stop back and answers any other as interrupted", () => {
  at(0);
  const start = sendCommand(db, "start");
  const stop = sendCommand(db, "stop");
  const done = sendCommand(db, "stop");
  for (const _ of [start, stop, done]) claimCommand(db);
  answerCommand(db, done, { ok: true, result: null });
  const waiting = sendCommand(db, "retry");

  at(50);
  recoverCommands(db);
  expect(readAnswer(db, start)).toEqual({ ok: false, reason: "interrupted, try again" });
  expect(readAnswer(db, done)).toEqual({ ok: true, result: null });
  expect([claimCommand(db)?.id, claimCommand(db)?.id, claimCommand(db)?.id]).toEqual([
    stop,
    waiting,
    undefined,
  ]);
});
