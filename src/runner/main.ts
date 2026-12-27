// The runner: carries out the commands the app saves. Started by `just start-runner`.
import { join } from "node:path";
import Database from "better-sqlite3";
import { answerCommand, type Command, claimCommand, recoverCommands } from "../core/commands.ts";
import type { CommandAnswer } from "../core/contract.ts";
import { type Db, openDb } from "../core/db/open.ts";
import { beat } from "../core/runner-status.ts";
import { createDataDir, databasePath } from "../core/settings.ts";
import { keepFresh, refresh } from "./projects/refresh.ts";
import { version } from "./version.ts";

const BEAT_EVERY = 5000;
const LOOK_EVERY = 500;

/**
 * What to do for each kind of command. The result is saved as JSON. A throw refuses the command, and
 * so does a result that JSON cannot hold.
 */
export type Handlers = Readonly<Record<string, (payload: unknown, db: Db) => unknown>>;

/** Returns the runner's one connection to the database. */
export function startRunner(dir: string, handlers: Handlers): Db {
  holdLock(dir);
  const db = openDb(databasePath(dir), "normal");
  recoverCommands(db);

  const current = version();
  beat(db, current);
  setInterval(() => beat(db, current), BEAT_EVERY);
  setInterval(() => {
    // Side by side, so that a stop does not wait for something slow.
    for (let next = claimCommand(db); next; next = claimCommand(db)) {
      void carryOut(db, next, handlers);
    }
  }, LOOK_EVERY);
  return db;
}

async function carryOut(db: Db, { id, kind, payload }: Command, handlers: Handlers): Promise<void> {
  let answer: CommandAnswer;
  try {
    const handler = Object.hasOwn(handlers, kind) ? handlers[kind] : undefined;
    if (!handler) throw new Error(`the runner does not know the command ${kind}`);
    answer = { ok: true, result: asJson(kind, await handler(payload, db)) };
  } catch (error) {
    answer = { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
  answerCommand(db, id, answer);
}

/** The result as it will be read back. Throws when JSON has no form for it. */
function asJson(kind: string, result: unknown): (CommandAnswer & { ok: true })["result"] {
  try {
    // `JSON.stringify` returns undefined for a function, which `JSON.parse` then refuses.
    return JSON.parse(JSON.stringify(result ?? null));
  } catch (cause) {
    throw new Error(`${kind} was carried out, but its result cannot be saved as JSON`, { cause });
  }
}

/**
 * Makes this the only runner on the data folder, for as long as the process lives: the system lets
 * go of the lock when it dies, however it dies.
 */
function holdLock(dir: string): void {
  const lock = new Database(join(dir, "runner.lock"), { timeout: 0 });
  try {
    lock.exec("BEGIN EXCLUSIVE");
  } catch (error) {
    lock.close();
    if (error instanceof Database.SqliteError && error.code === "SQLITE_BUSY") {
      throw new Error(`another runner is already using ${dir}`, { cause: error });
    }
    throw error;
  }
  // Also keeps `lock` in use: it would be closed, and the lock let go, once nothing refers to it.
  process.on("exit", () => lock.close());
}

if (import.meta.main) {
  try {
    const dir = createDataDir();
    const db = startRunner(dir, { refresh: (_, db) => refresh(db, dir) });
    keepFresh(db, dir);
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
}
