import { type ChildProcess, fork, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { addProject, ask, pairedDevice } from "../../e2e/seed.ts";
import { saveSubscription } from "../core/alerts.ts";
import { readAnswer, sendCommand } from "../core/commands.ts";
import type { CommandAnswer } from "../core/contract.ts";
import { type Db, openDb, write } from "../core/db/open.ts";
import { answerQuestion } from "../core/questions.ts";
import { runnerAlive } from "../core/runner-status.ts";
import { databasePath } from "../core/settings.ts";
import { updatePath } from "../core/update.ts";
import { version } from "./version.ts";

/** Enough for a process to start on a busy machine. */
const PATIENCE = 15_000;
let dir: string;
let db: Db;
const runners: ChildProcess[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dawnshift-runner-"));
  db = openDb(databasePath(dir), "normal");
});

afterEach(async () => {
  await Promise.all(runners.splice(0).map(kill));
  db.close();
  rmSync(dir, { recursive: true });
});

function start(...args: string[]): ChildProcess {
  const runner = fork(new URL("./main.worker.ts", import.meta.url), [dir, ...args], {
    execArgv: [],
  });
  runners.push(runner);
  return runner;
}

/** With no chance to clean up. */
async function kill(runner: ChildProcess): Promise<void> {
  if (runner.exitCode !== null || runner.signalCode !== null) return;
  runner.kill("SIGKILL");
  await once(runner, "exit");
}

async function answer(id: number): Promise<CommandAnswer | undefined> {
  await expect.poll(() => readAnswer(db, id), { timeout: PATIENCE }).toBeDefined();
  return readAnswer(db, id);
}

test("answers each command with a result or a reason", async () => {
  start();
  const cases: [string, CommandAnswer][] = [
    ["echo", { ok: true, result: { a: 1 } }],
    ["nothing", { ok: true, result: null }],
    ["fail", { ok: false, reason: "it did not work" }],
    ["dance", { ok: false, reason: "the runner does not know the command dance" }],
    ["toString", { ok: false, reason: "the runner does not know the command toString" }],
  ];
  const ids = cases.map(([kind]) => sendCommand(db, kind, { a: 1 }));
  for (const [index, [kind, expected]] of cases.entries()) {
    expect(await answer(ids[index] as number), kind).toEqual(expected);
  }
}, 60_000);

test("refuses a command whose result cannot be saved as JSON, and goes on", async () => {
  start();
  for (const kind of ["circular", "bigint", "function"]) {
    expect(await answer(sendCommand(db, kind)), kind).toEqual({
      ok: false,
      reason: `${kind} was carried out, but its result cannot be saved as JSON`,
    });
  }
  expect(await answer(sendCommand(db, "echo", "still here"))).toEqual({
    ok: true,
    result: "still here",
  });
}, 60_000);

test("one command that takes long does not hold up the next", async () => {
  const runner = start();
  const said = once(runner, "message");
  sendCommand(db, "start");
  const id = sendCommand(db, "echo", "quick");
  expect(await answer(id)).toEqual({ ok: true, result: "quick" });
  expect((await said)[0]).toEqual({ start: true });
}, 60_000);

test("killed between claiming and answering: a stop is carried out after a restart, any other command is answered as interrupted", async () => {
  const first = start("hang");
  const seen: unknown[] = [];
  first.on("message", (message) => seen.push(message));
  const startId = sendCommand(db, "start");
  const stopId = sendCommand(db, "stop", { id: 7 });
  await expect
    .poll(() => seen, { timeout: PATIENCE })
    .toEqual([{ start: true }, { stop: { id: 7 } }]);
  await kill(first);
  expect([readAnswer(db, startId), readAnswer(db, stopId)]).toEqual([undefined, undefined]);

  const again: unknown[] = [];
  start().on("message", (message) => again.push(message));
  expect(await answer(startId)).toEqual({ ok: false, reason: "interrupted, try again" });
  expect(await answer(stopId)).toEqual({ ok: true, result: "stopped" });
  await expect.poll(() => again, { timeout: PATIENCE }).toEqual([{ stop: { id: 7 } }]);
}, 60_000);

test("a second runner on the same data folder exits with a message, and a new one starts after a kill", async () => {
  const first = start();
  await expect.poll(() => runnerAlive(db), { timeout: PATIENCE }).toBe(true);
  const second = spawnSync(process.execPath, [resolve("src/runner/main.ts")], {
    env: { ...process.env, DAWNSHIFT_DATA_DIR: dir },
    encoding: "utf8",
    timeout: PATIENCE,
  });
  expect(second.stderr).toBe(`another runner is already using ${dir}\n`);
  expect(second.status).toBe(1);

  await kill(first);
  start();
  const id = sendCommand(db, "echo", "hello");
  expect(await answer(id)).toEqual({ ok: true, result: "hello" });
}, 60_000);

test("the heartbeat carries the version and is repeated", async () => {
  start();
  const beatAt = () => db.prepare("SELECT beat_at FROM runner_status").pluck().get() as number;
  await expect.poll(beatAt, { timeout: PATIENCE }).toBeGreaterThan(0);
  expect(db.prepare("SELECT version FROM runner_status").pluck().get()).toBe(version());
  const first = beatAt();
  await expect.poll(beatAt, { timeout: PATIENCE }).toBeGreaterThan(first);
}, 60_000);

/** What a runner changes when it works. */
const work = () =>
  ["runs", "run_events", "questions", "commands", "alerts", "features", "push_key"].map((table) =>
    db.prepare(`SELECT * FROM ${table}`).all(),
  );

test("a runner on hold sends its heartbeat and does nothing else until the hold is lifted", async () => {
  addProject(dir);
  answerQuestion(db, { id: ask(db), option: "Drop the index" });
  pairedDevice(dir);
  saveSubscription(db, 1, {
    endpoint: "https://web.push.apple.com/1",
    keys: { p256dh: "p", auth: "a" },
  });
  write(db, () => {
    db.exec(`
      UPDATE questions SET send_at = 1;
      -- About something that is over, so it is removed and not sent.
      INSERT INTO alerts (subscription_id, run_id, kind, next_at) VALUES (1, 1, 'stuck', 1);
      -- Claimed by the runner before this one.
      INSERT INTO commands (kind, payload, sent_at, claimed_at) VALUES ('refresh', 'null', 1, 1);
    `);
  });
  const waiting = sendCommand(db, "dance");
  const workDir = mkdtempSync(join(tmpdir(), "dawnshift-work-"));
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ workDir }));
  writeFileSync(updatePath(dir), "{}");
  const before = work();
  const beatAt = () => db.prepare("SELECT beat_at FROM runner_status").pluck().get() ?? 0;

  const runner = fork(resolve("test/scripted-run.worker.ts"), {
    execArgv: [],
    env: { ...process.env, DAWNSHIFT_DATA_DIR: dir, DOCKER_HOST: "unix:///nowhere.sock" },
  });
  runners.push(runner);
  await expect.poll(beatAt, { timeout: PATIENCE }).toBeGreaterThan(0);
  const first = beatAt();
  await expect.poll(beatAt, { timeout: PATIENCE }).toBeGreaterThan(first as number);
  expect(work()).toEqual(before);
  expect(existsSync(join(dir, "stage.pid"))).toBe(false);

  rmSync(updatePath(dir));
  expect(await answer(waiting)).toMatchObject({ ok: false });
  expect(readAnswer(db, 1)).toEqual({ ok: false, reason: "interrupted, try again" });
  await expect.poll(() => existsSync(join(dir, "stage.pid")), { timeout: PATIENCE }).toBe(true);
  await expect
    .poll(() => db.prepare("SELECT count(*) FROM alerts").pluck().get(), { timeout: PATIENCE })
    .toBe(0);
  rmSync(workDir, { recursive: true });
}, 60_000);
