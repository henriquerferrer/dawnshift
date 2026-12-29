import type { Db } from "../open.ts";

/** The devices that get alerts, and the alerts that have yet to be sent. Times are epoch milliseconds. */
export function alerts(db: Db): void {
  db.exec(`
    -- The public half of the runner's keys, which a browser needs to subscribe.
    CREATE TABLE push_key (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      public_key TEXT NOT NULL
    ) STRICT;

    CREATE TABLE push_subscriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      -- A device is one browser, and that has one subscription.
      device_id INTEGER NOT NULL UNIQUE REFERENCES devices (id),
      endpoint TEXT NOT NULL UNIQUE,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL
    ) STRICT;

    -- One row for each device that an alert goes to. It is removed once the alert is sent.
    CREATE TABLE alerts (
      -- AUTOINCREMENT: a device shows an alert in place of another one with the same number.
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      subscription_id INTEGER NOT NULL REFERENCES push_subscriptions (id) ON DELETE CASCADE,
      run_id INTEGER NOT NULL REFERENCES runs (id),
      kind TEXT NOT NULL CHECK (kind IN ('question', 'stuck', 'finished')),
      question_id INTEGER REFERENCES questions (id),
      tries INTEGER NOT NULL DEFAULT 0,
      next_at INTEGER NOT NULL,
      CHECK ((kind = 'question') = (question_id IS NOT NULL))
    ) STRICT;
  `);
}
