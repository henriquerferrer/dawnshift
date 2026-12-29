// The way back from an update: a copy of the database as it was, and what puts that in place again.
import { existsSync, rmSync } from "node:fs";
import Database from "better-sqlite3";
import { removeSubscriptionOf } from "../alerts.ts";
import { clock } from "../clock.ts";
import { listDevices, removeDevice } from "../devices.ts";
import { type Db, openDb, PATIENCE, write } from "./open.ts";

/** Copies the database at `path` as it is now, with what is in its write-ahead log. */
export async function copyDatabase(path: string, copy: string): Promise<void> {
  removeDatabase(copy);
  const db = new Database(path, { fileMustExist: true, timeout: PATIENCE });
  try {
    await db.backup(copy);
  } finally {
    db.close();
  }
}

/** Removes a database that no program has open. */
export function removeDatabase(path: string): void {
  for (const suffix of ["", "-wal", "-shm"]) rmSync(`${path}${suffix}`, { force: true });
}

/**
 * Gives the database at `path` the contents of `copy` again, and carries over what the owner took
 * back since the copy was made. It happens in one transaction. A program that has the database open,
 * such as the `dawnshift` command, changes it before that or after, and is not left with a file that
 * nobody reads any more. After a crash it can be done again.
 */
export function putBack(path: string, copy: string): void {
  // `openDb` would make an empty one.
  if (!existsSync(copy)) throw new Error(`${copy} is gone`);
  // The copy is the way back, so its tables stay as they are.
  const before = openDb(copy, "normal", undefined, { mayUpgrade: false });
  try {
    const now = new Database(path, { fileMustExist: true, timeout: PATIENCE });
    try {
      // Tables go and come in any order.
      now.pragma("foreign_keys = OFF");
      now
        .transaction(() => {
          carryOver(now, before);
          replace(now, before);
        })
        .immediate();
    } finally {
      now.close();
    }
  } finally {
    before.close();
  }
}

/**
 * Carries over what the owner took back in the new version, whose runner was on hold all the time.
 * It reads tables that the new version may have changed: src/core/db/migrations/index.ts says which
 * columns have to stay.
 */
function carryOver(now: Db, before: Db): void {
  const all = <T>(sql: string) => now.prepare<[], T>(sql).pluck().all();
  write(before, () => {
    const devices = new Set(all<number>("SELECT id FROM devices"));
    for (const { id } of listDevices(before)) if (!devices.has(id)) removeDevice(before, id);

    const withAlerts = new Set(all<number>("SELECT device_id FROM push_subscriptions"));
    const had = before
      .prepare<[], number>("SELECT device_id FROM push_subscriptions")
      .pluck()
      .all();
    for (const id of had) if (!withAlerts.has(id)) removeSubscriptionOf(before, id);

    // A code works once.
    before
      .prepare("DELETE FROM pairing_codes WHERE code_hash NOT IN (SELECT value FROM json_each(?))")
      .run(JSON.stringify(all("SELECT code_hash FROM pairing_codes")));

    carryCommands(now, before);
    carryUndone(now, before);

    // A page that was left open may still ask by a number from the new version.
    const lastNumbers = now
      .prepare<[], { name: string; seq: number }>("SELECT name, seq FROM sqlite_sequence")
      .all();
    for (const { name, seq } of lastNumbers) {
      if (!before.prepare("SELECT 1 FROM sqlite_schema WHERE name = ?").get(name)) continue;
      const raised = before
        .prepare("UPDATE sqlite_sequence SET seq = max(seq, ?) WHERE name = ?")
        .run(seq, name);
      if (raised.changes === 0) {
        before.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)").run(name, seq);
      }
    }
  });
}

type Waiting = {
  id: number;
  kind: string;
  payload: string;
  sent_at: number;
  withdrawn_at: number | null;
};

/**
 * A command that was withdrawn stays so, and a new Stop still waits. Another new command is lost, so
 * it comes back as withdrawn, which is what the page that sent it then hears.
 */
function carryCommands(now: Db, before: Db): void {
  const waiting = now
    .prepare<[], Waiting>(
      `SELECT id, kind, payload, sent_at, withdrawn_at FROM commands
       WHERE claimed_at IS NULL AND answered_at IS NULL`,
    )
    .all();
  const isKnown = before.prepare("SELECT 1 FROM commands WHERE id = ?");
  const withdraw = before.prepare("UPDATE commands SET withdrawn_at = ? WHERE id = ?");
  const add = before.prepare(
    `INSERT INTO commands (id, kind, payload, sent_at, withdrawn_at)
     VALUES (@id, @kind, @payload, @sent_at, @withdrawn_at)`,
  );
  for (const command of waiting) {
    if (isKnown.get(command.id)) {
      if (command.withdrawn_at !== null) withdraw.run(command.withdrawn_at, command.id);
    } else {
      const lost = command.kind === "stop" ? null : clock.now();
      add.run({ ...command, withdrawn_at: command.withdrawn_at ?? lost });
    }
  }
}

/** An answer that is not there any more, or not the same one, is not sent. The question shows again. */
function carryUndone(now: Db, before: Db): void {
  const answeredAt = now.prepare<[number], number>(
    "SELECT answered_at FROM questions WHERE id = ?",
  );
  const unsent = before
    .prepare<[], { id: number; answered_at: number }>(
      `SELECT id, answered_at FROM questions
       WHERE answer IS NOT NULL AND sent_at IS NULL AND closed_at IS NULL`,
    )
    .all();
  for (const { id, answered_at } of unsent) {
    if (answeredAt.pluck().get(id) === answered_at) continue;
    before
      .prepare(
        "UPDATE questions SET answer = NULL, answered_at = NULL, send_at = NULL WHERE id = ?",
      )
      .run(id);
  }
}

type Part = { type: string; name: string; sql: string };

/** Belongs in a transaction on `db`. Gives it the tables of `source`, with their rows, and no others. */
function replace(db: Db, source: Db): void {
  const parts = (of: Db) =>
    of
      .prepare<[], Part>(
        `SELECT type, name, sql FROM sqlite_schema
         WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
         ORDER BY type = 'table'`,
      )
      .all();
  // The views come first here. Indexes and triggers go with their tables.
  for (const { type, name } of parts(db)) {
    if (type === "view" || type === "table") db.exec(`DROP ${type} IF EXISTS ${quoted(name)}`);
  }
  // And last here, when the rows are in.
  for (const { type, name, sql } of parts(source).reverse()) {
    db.exec(sql);
    if (type === "table") copyRows(db, source, name);
  }
  db.exec("DELETE FROM sqlite_sequence");
  copyRows(db, source, "sqlite_sequence");
  db.pragma(`user_version = ${source.pragma("user_version", { simple: true })}`);
}

function copyRows(db: Db, source: Db, table: string): void {
  const rows = source.prepare<[], unknown[]>(`SELECT * FROM ${quoted(table)}`).raw();
  const places = rows.columns().map(() => "?");
  const add = db.prepare(`INSERT INTO ${quoted(table)} VALUES (${places})`);
  // Without rounding a number that is too large for JavaScript.
  for (const row of rows.safeIntegers().iterate()) add.run(row);
}

const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;
