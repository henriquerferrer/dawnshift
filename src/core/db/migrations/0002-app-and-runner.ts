import type { Db } from "../open.ts";

/** What the app and the runner tell each other. Times are epoch milliseconds. */
export function appAndRunner(db: Db): void {
  db.exec(`
    -- AUTOINCREMENT: a number is not used again after its row is removed, so a watcher that has
    -- read up to n does not miss a later row.
    CREATE TABLE changes (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      topic TEXT NOT NULL,
      id TEXT NOT NULL,
      at INTEGER NOT NULL
    ) STRICT;

    CREATE TABLE commands (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      payload TEXT NOT NULL CHECK (json_valid(payload)),
      sent_at INTEGER NOT NULL,
      withdrawn_at INTEGER,
      claimed_at INTEGER,
      answered_at INTEGER,
      answer TEXT CHECK (json_valid(answer)),
      CHECK (withdrawn_at IS NULL OR (claimed_at IS NULL AND answered_at IS NULL)),
      CHECK ((answered_at IS NULL) = (answer IS NULL))
    ) STRICT;

    CREATE TABLE runner_status (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      version TEXT NOT NULL,
      beat_at INTEGER NOT NULL
    ) STRICT;
  `);
}
