import type { Db } from "../open.ts";

/** The runs and what happened in each. Times are epoch milliseconds. */
export function runs(db: Db): void {
  db.exec(`
    -- AUTOINCREMENT: a run's number is in the name of its branch, so it is not used again.
    CREATE TABLE runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT NOT NULL,
      feature_id TEXT NOT NULL,
      feature_title TEXT NOT NULL,
      feature_body TEXT NOT NULL,
      stage TEXT NOT NULL
        CHECK (stage IN ('build', 'review', 'fix', 'publish', 'checks', 'merge')),
      status TEXT NOT NULL CHECK (
        status IN ('running', 'waiting_answer', 'waiting_usage', 'stuck', 'stopped', 'merged')
      ),
      attempts INTEGER NOT NULL DEFAULT 0,
      sent_back INTEGER NOT NULL DEFAULT 0 CHECK (sent_back IN (0, 1)),
      fix_rounds INTEGER NOT NULL DEFAULT 0,
      reviewed_sha TEXT,
      pushed_at INTEGER,
      session_id TEXT,
      branch TEXT,
      workspace TEXT,
      pr_number INTEGER,
      head_sha TEXT,
      resume_at INTEGER,
      stop_requested INTEGER NOT NULL DEFAULT 0 CHECK (stop_requested IN (0, 1)),
      reason TEXT,
      started_at INTEGER NOT NULL,
      ended_at INTEGER,
      CHECK ((status IN ('stopped', 'merged')) = (ended_at IS NOT NULL)),
      CHECK (status <> 'waiting_usage' OR resume_at IS NOT NULL),
      CHECK (status <> 'stuck' OR reason IS NOT NULL)
    ) STRICT;

    -- The rows without an end have the same value here, so there can be one of them.
    CREATE UNIQUE INDEX one_open_run ON runs ((ended_at IS NULL)) WHERE ended_at IS NULL;

    CREATE TABLE run_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id INTEGER NOT NULL REFERENCES runs (id),
      at INTEGER NOT NULL,
      stage TEXT NOT NULL,
      kind TEXT NOT NULL,
      text TEXT NOT NULL,
      detail TEXT
    ) STRICT;

    CREATE INDEX events_of_run ON run_events (run_id);
  `);
}
