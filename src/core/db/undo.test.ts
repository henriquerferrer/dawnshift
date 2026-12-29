import { fork } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, test } from "vitest";
import { saveAlerts } from "../../runner/push/alerts.ts";
import { sendAnswer } from "../../runner/questions.ts";
import { saveSubscription, subscriptions } from "../alerts.ts";
import { claimCommand, sendCommand, settleCommand, withdrawCommand } from "../commands.ts";
import {
  createPairingCode,
  listDevices,
  pairDevice,
  pairedDevice,
  removeDevice,
} from "../devices.ts";
import { answerQuestion, undoAnswer } from "../questions.ts";
import { readRun } from "../runs.ts";
import { MIGRATIONS } from "./migrations/index.ts";
import { type Db, openDb, schemaVersion, write } from "./open.ts";
import { copyDatabase, putBack } from "./undo.ts";

let dir: string;
let path: string;
let copy: string;
let db: Db;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dawnshift-undo-"));
  path = join(dir, "dawnshift.db");
  copy = join(dir, "copy.db");
  db = openDb(path, "normal");
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true });
});

/** What a next version adds and changes. */
const LATER = [
  ...MIGRATIONS,
  (db: Db) => {
    db.exec(`
      CREATE TABLE later (id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER REFERENCES runs (id));
      CREATE INDEX of_run ON later (run_id);
      CREATE VIEW all_later AS SELECT * FROM later;
      INSERT INTO later (run_id) SELECT id FROM runs;
      ALTER TABLE runs ADD COLUMN later TEXT;
      ALTER TABLE devices RENAME COLUMN name TO label;
      DROP TABLE features;
    `);
  },
];

/** Copies the database, and lets the next version use it. `during` is what happens then. */
async function tryNext(during: (db: Db) => void): Promise<void> {
  db.close();
  await copyDatabase(path, copy);
  const next = openDb(path, "normal", LATER);
  during(next);
  next.close();
}

/** Puts the version before back, and returns its database. */
function undo(): Db {
  putBack(path, copy);
  db = openDb(path, "normal");
  return db;
}

function pair(on: Db, name: string): string {
  const result = pairDevice(on, { code: createPairingCode(on), name, address: "" });
  if (!result.ok) throw new Error(result.reason);
  return result.token;
}

const getAlerts = (on: Db, device: number) =>
  saveSubscription(on, device, {
    endpoint: `https://web.push.apple.com/${device}`,
    keys: { p256dh: "p", auth: "a" },
  });

/** A run that waits for an answer. */
function addRun(on: Db): void {
  write(on, () => {
    on.exec(`
      INSERT INTO runs
        (project_id, feature_id, feature_title, feature_body, stage, status, started_at)
      VALUES ('example', 'F1.1', 'Drinks', '', 'build', 'waiting_answer', 1);
      INSERT INTO run_events (run_id, at, stage, kind, text) VALUES (1, 1, 'build', 'started', 'Go');
      INSERT INTO questions (run_id, tool_use_id, prompt, options, asked_at)
      VALUES (1, 'toolu_1', 'Tea or coffee?', '[{"label":"Tea","description":"Hot"}]', 1);
      INSERT INTO features (project_id, list, read_at) VALUES ('example', '[]', 1);
    `);
  });
}

const question = (on: Db) =>
  on.prepare("SELECT answer, answered_at, send_at, sent_at FROM questions").get();
const UNANSWERED = { answer: null, answered_at: null, send_at: null, sent_at: null };

const commands = (on: Db) =>
  on
    .prepare(
      "SELECT id, kind, payload, claimed_at, withdrawn_at IS NOT NULL AS withdrawn FROM commands",
    )
    .all();

/** Everything that the database holds. */
function contents(on: Db): unknown {
  const schema = on
    .prepare<[], { type: string; name: string; sql: string | null }>(
      "SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name",
    )
    .all();
  const tables = schema.filter(({ type }) => type === "table").map(({ name }) => name);
  const rows = tables.map((name) => [name, on.prepare(`SELECT * FROM "${name}" ORDER BY 1`).all()]);
  return { version: schemaVersion(on), schema, rows: Object.fromEntries(rows) };
}

test("a change that is only in the write-ahead log is in the copy", async () => {
  const program = fork(new URL("./undo.worker.ts", import.meta.url), [path], { execArgv: [] });
  await once(program, "message");
  // With no chance to move its change into the database file.
  program.kill("SIGKILL");
  await once(program, "exit");
  const plain = join(dir, "plain.db");
  copyFileSync(path, plain);
  await copyDatabase(path, copy);
  const devices = (file: string) => {
    const opened = openDb(file, "normal");
    const names = listDevices(opened).map(({ name }) => name);
    opened.close();
    return names;
  };
  expect(devices(plain)).toEqual([]);
  expect(devices(copy)).toEqual(["In the log"]);
});

test("a copy takes the place of an older one", async () => {
  pair(db, "iPhone");
  await copyDatabase(path, copy);
  removeDevice(db, 1);
  await copyDatabase(path, copy);
  const copied = openDb(copy, "normal");
  expect(listDevices(copied)).toEqual([]);
  copied.close();
});

test("everything is as it was, whatever the next version did to the tables", async () => {
  addRun(db);
  pair(db, "iPhone");
  getAlerts(db, 1);
  sendCommand(db, "refresh", { big: "x".repeat(10_000) });
  write(db, () => saveAlerts(db, { ...readRun(db, 1)?.run, status: "waiting_answer" } as never));
  const before = contents(db);
  await tryNext((next) => {
    write(next, () => next.exec("UPDATE runs SET later = 'x', status = 'running'"));
  });
  expect(contents(undo())).toEqual(before);
  expect(db.pragma("foreign_key_check")).toEqual([]);
  expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
});

test("a program that has the database open sees the one before, and does harm to neither", async () => {
  addRun(db);
  await tryNext(() => {});
  const other = openDb(path, "normal", LATER);
  expect(other.prepare("SELECT count(*) FROM later").pluck().get()).toBe(1);
  undo();
  expect(schemaVersion(other)).toBe(MIGRATIONS.length);
  sendCommand(other, "refresh");
  other.close();
  expect(commands(db)).toHaveLength(1);
  expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
});

test("a Stop that is waiting is kept with its number, and other commands come back as withdrawn", async () => {
  sendCommand(db, "refresh");
  claimCommand(db);
  await tryNext((next) => {
    expect(sendCommand(next, "start", { projectId: "example", featureId: "F1.2" })).toBe(2);
    expect(sendCommand(next, "stop", { id: 1 })).toBe(3);
    expect(sendCommand(next, "retry", { id: 1 })).toBe(4);
  });
  undo();
  expect(claimCommand(db)).toEqual({ id: 3, kind: "stop", payload: { id: 1 } });
  expect(claimCommand(db)).toBeUndefined();
  // What the page that sent the Start hears.
  expect(settleCommand(db, 2)).toBe("withdrawn");
  expect(sendCommand(db, "refresh")).toBe(5);
});

test("a Start that was withdrawn does not begin, and one that still waits does", async () => {
  const start = sendCommand(db, "start");
  sendCommand(db, "refresh");
  await tryNext((next) => expect(withdrawCommand(next, start)).toBe(true));
  undo();
  expect(claimCommand(db)?.kind).toBe("refresh");
  expect(claimCommand(db)).toBeUndefined();
});

test.each(["undone", "undone and given again"])(
  "an answer that was %s is not sent",
  async (how) => {
    addRun(db);
    answerQuestion(db, { id: 1, option: "Tea" });
    await new Promise((done) => setTimeout(done, 5));
    await tryNext((next) => {
      expect(undoAnswer(next, 1)).toBe(true);
      if (how !== "undone")
        expect(answerQuestion(next, { id: 1, text: "Milk" })).toEqual({ ok: true });
    });
    undo();
    expect(question(db)).toEqual(UNANSWERED);
    sendAnswer(db, 1, () => expect.unreachable());
  },
);

test("an answer from before stays, and one from the next version is lost", async () => {
  addRun(db);
  answerQuestion(db, { id: 1, option: "Tea" });
  const answered = question(db);
  await tryNext(() => {});
  expect(question(undo())).toEqual(answered);

  write(db, () =>
    db.exec("UPDATE questions SET answer = NULL, answered_at = NULL, send_at = NULL"),
  );
  await tryNext((next) => answerQuestion(next, { id: 1, option: "Tea" }));
  expect(question(undo())).toEqual(UNANSWERED);
});

test("a device that was removed stays refused and gets no alerts", async () => {
  addRun(db);
  const [kept, removed] = [pair(db, "iPhone"), pair(db, "Lost laptop")];
  for (const device of [1, 2]) getAlerts(db, device);
  write(db, () => saveAlerts(db, { ...readRun(db, 1)?.run, status: "waiting_answer" } as never));
  await tryNext((next) => {
    write(next, () => {
      next.exec("DELETE FROM push_subscriptions WHERE device_id = 2");
      next.exec("DELETE FROM devices WHERE id = 2");
    });
  });
  undo();
  expect(pairedDevice(db, kept)).toBe(1);
  expect(pairedDevice(db, removed)).toBeUndefined();
  expect(subscriptions(db).map(({ name }) => name)).toEqual(["iPhone"]);
  expect(db.prepare("SELECT subscription_id FROM alerts").pluck().all()).toEqual([1]);
});

test("alerts that a device turned off stay off", async () => {
  pair(db, "iPhone");
  getAlerts(db, 1);
  await tryNext((next) => write(next, () => next.exec("DELETE FROM push_subscriptions")));
  undo();
  expect(listDevices(db)).toHaveLength(1);
  expect(subscriptions(db)).toEqual([]);
});

test("a pairing code that was used does not work again, and a device's number is not used again", async () => {
  const code = createPairingCode(db);
  const unused = createPairingCode(db);
  await tryNext((next) => {
    write(next, () => {
      next.exec("INSERT INTO devices (label, token_hash, paired_at) VALUES ('iPad', 'hash', 1)");
      next.exec("DELETE FROM pairing_codes WHERE rowid = 1");
    });
  });
  undo();
  expect(listDevices(db)).toEqual([]);
  const use = (code: string) => pairDevice(db, { code, name: "iPad", address: "" });
  expect(use(code)).toEqual({ ok: false, reason: "wrong_code" });
  expect(use(unused)).toMatchObject({ ok: true });
  expect(listDevices(db)).toMatchObject([{ id: 2 }]);
});

test.each([
  ["it was through", false],
  ["the database was yet to be changed", true],
])("doing it again after a crash when %s is as good as once", async (_, isEarly) => {
  addRun(db);
  answerQuestion(db, { id: 1, option: "Tea" });
  pair(db, "iPhone");
  await tryNext((next) => {
    undoAnswer(next, 1);
    sendCommand(next, "start");
    sendCommand(next, "stop", { id: 1 });
    write(next, () => next.exec("DELETE FROM devices"));
  });
  const next = join(dir, "next.db");
  await copyDatabase(path, next);
  const once = contents(undo());
  db.close();
  // The copy has been changed by then, and the database has not.
  if (isEarly) await copyDatabase(next, path);
  expect(contents(undo())).toEqual(once);
  expect(claimCommand(db)?.kind).toBe("stop");
});

test("nothing is changed when the copy is gone", () => {
  pair(db, "iPhone");
  expect(() => putBack(path, copy)).toThrow(copy);
  expect(listDevices(db)).toHaveLength(1);
});

test("nothing is changed when what the owner took back cannot be read", async () => {
  pair(db, "iPhone");
  await tryNext((next) => write(next, () => next.exec("ALTER TABLE devices RENAME TO gadgets")));
  expect(() => putBack(path, copy)).toThrow(/devices/);
  db = openDb(path, "normal", LATER);
  expect(db.prepare("SELECT count(*) FROM gadgets").pluck().get()).toBe(1);
});

test("a copy from an older version than this one is not changed, and not put back", async () => {
  db.close();
  rmSync(path);
  openDb(path, "normal", MIGRATIONS.slice(0, -1)).close();
  await copyDatabase(path, copy);
  expect(() => putBack(path, copy)).toThrow(/older version/);
  const kept = new Database(copy, { readonly: true });
  expect(schemaVersion(kept)).toBe(MIGRATIONS.length - 1);
  kept.close();
  db = openDb(path, "normal");
});
