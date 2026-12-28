import type { Db } from "../open.ts";

/** What agents asked the owner, and the answers. Times are epoch milliseconds. */
export function questions(db: Db): void {
  db.exec(`
    CREATE TABLE questions (
      -- AUTOINCREMENT: a page that was left open must not answer another question by an old number.
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id INTEGER NOT NULL REFERENCES runs (id),
      -- The call in the agent's session that waits for the answer.
      tool_use_id TEXT NOT NULL,
      prompt TEXT NOT NULL,
      -- A list of {label, description}, as JSON.
      options TEXT NOT NULL CHECK (json_valid(options)),
      asked_at INTEGER NOT NULL,
      answer TEXT,
      answered_at INTEGER,
      -- Until then the owner can undo the answer.
      send_at INTEGER,
      sent_at INTEGER,
      -- When the run was stopped with the question still open.
      closed_at INTEGER,
      CHECK ((answer IS NULL) = (answered_at IS NULL)),
      CHECK ((answer IS NULL) = (send_at IS NULL)),
      CHECK (sent_at IS NULL OR (answer IS NOT NULL AND closed_at IS NULL))
    ) STRICT;

    CREATE UNIQUE INDEX one_open_question ON questions (run_id)
      WHERE sent_at IS NULL AND closed_at IS NULL;
  `);
}
