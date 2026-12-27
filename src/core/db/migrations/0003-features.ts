import type { Db } from "../open.ts";

/** What the runner last read of each project's features. Times are epoch milliseconds. */
export function features(db: Db): void {
  db.exec(`
    CREATE TABLE features (
      project_id TEXT PRIMARY KEY,
      -- The last list that could be read, as JSON, and when that was.
      list TEXT CHECK (json_valid(list)),
      read_at INTEGER,
      -- Why the latest try failed. Empty when it did not.
      reason TEXT,
      CHECK ((list IS NULL) = (read_at IS NULL)),
      CHECK (list IS NOT NULL OR reason IS NOT NULL)
    ) STRICT;
  `);
}
