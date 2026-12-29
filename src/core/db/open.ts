import Database from "better-sqlite3";
import { clock } from "../clock.ts";
import { MIGRATIONS } from "./migrations/index.ts";

export type Db = Database.Database;
/** Whether a database holds real work or the made-up work of a demo. Fixed when it is created. */
export type Mode = "normal" | "demo";
export type Migration = (db: Db) => void;

/** How long to wait, in milliseconds, for another program to let go of the file. */
export const PATIENCE = 10_000;

/**
 * Opens the database, and makes it if it is not there. Throws when it has the other mode. `any` is
 * for a program that goes by the mode that it finds; a new database is then a normal one. Brings one
 * from an older version up to date, unless `mayUpgrade` is false: then it throws.
 */
export function openDb(
  path: string,
  mode: Mode | "any",
  migrations = MIGRATIONS,
  { mayUpgrade = true } = {},
): Db {
  const db = new Database(path, { timeout: PATIENCE });
  try {
    turnOnWal(db);
    db.transaction(() => migrate(db, path, mode, migrations, mayUpgrade)).immediate();
    // From here on SQLite refuses changes, except inside `write`.
    db.pragma("query_only = ON");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** One more connection to a database that is already open. It can only read. */
export function openReader(db: Db): Db {
  return new Database(db.name, { readonly: true, timeout: PATIENCE });
}

/** The mode that the database was created in. */
export function modeOf(db: Db): Mode {
  return db.prepare<[], Mode>("SELECT value FROM meta WHERE key = 'mode'").pluck().get() as Mode;
}

/** The number of migrations the database has had. */
export function schemaVersion(db: Db): number {
  return db.pragma("user_version", { simple: true }) as number;
}

/**
 * Runs `fn` in one transaction and returns its result. The transaction takes the write lock before
 * `fn` starts: one that reads first and takes the lock at its first change fails at once when
 * another program wrote in between. A `write` inside another belongs to the outer one.
 */
export function write<T>(db: Db, fn: () => T): T {
  if (db.inTransaction) return db.transaction(fn)();
  db.pragma("query_only = OFF");
  try {
    return db.transaction(fn).immediate();
  } finally {
    db.pragma("query_only = ON");
  }
}

function migrate(
  db: Db,
  path: string,
  mode: Mode | "any",
  migrations: readonly Migration[],
  mayUpgrade: boolean,
): void {
  const from = schemaVersion(db);
  if (from > migrations.length) {
    throw new Error(
      `${path} has schema ${from}, newer than the ${migrations.length} this version of Dawnshift knows`,
    );
  }
  if (from > 0) {
    const saved = modeOf(db);
    if (mode !== "any" && saved !== mode) {
      throw new Error(`${path} was created in ${saved} mode and cannot be opened in ${mode} mode`);
    }
  }
  if (from === migrations.length) return;
  if (from > 0 && !mayUpgrade) {
    throw new Error(
      `${path} is still as an older version of Dawnshift left it. The app and the runner of this version bring it up to date when they start. During an update, try again in a minute.`,
    );
  }
  for (const migration of migrations.slice(from)) migration(db);
  if (from === 0)
    db.prepare("INSERT INTO meta VALUES ('mode', ?)").run(mode === "any" ? "normal" : mode);
  db.pragma(`user_version = ${migrations.length}`);
}

/** SQLite does not wait by itself when another program holds the file during this switch. */
function turnOnWal(db: Db): void {
  const deadline = clock.now() + PATIENCE;
  for (;;) {
    try {
      db.pragma("journal_mode = WAL");
      return;
    } catch (error) {
      const busy = error instanceof Database.SqliteError && error.code.startsWith("SQLITE_BUSY");
      if (!busy || clock.now() > deadline) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
}
