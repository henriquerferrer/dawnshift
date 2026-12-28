import type { Db } from "../open.ts";

/** Who may use the app, and how a device gets in. Times are epoch milliseconds. */
export function devices(db: Db): void {
  db.exec(`
    -- AUTOINCREMENT: an open event stream knows its device by number, so a removed device's number
    -- must not come back as another one's.
    CREATE TABLE devices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      paired_at INTEGER NOT NULL
    ) STRICT;

    CREATE TABLE pairing_codes (
      code_hash TEXT PRIMARY KEY,
      made_at INTEGER NOT NULL
    ) STRICT;

    -- Wrong codes, by the address they came from.
    CREATE TABLE pairing_tries (
      address TEXT NOT NULL,
      at INTEGER NOT NULL
    ) STRICT;
  `);
}
