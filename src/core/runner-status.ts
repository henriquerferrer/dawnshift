import { signal } from "./changes.ts";
import { clock } from "./clock.ts";
import type { Signal } from "./contract.ts";
import { type Db, write } from "./db/open.ts";

const SILENT_AFTER = 30_000;

/** There is one runner, so its signals carry one id. */
export const RUNNER = { topic: "runner", id: "1" } as const satisfies Signal;

/** For the runner, every few seconds. Signals when that changes what `runnerAlive` or a reader of the version sees. */
export function beat(db: Db, version: string): void {
  write(db, () => {
    const before = db.prepare("SELECT version FROM runner_status").pluck().get();
    const news = before !== version || !runnerAlive(db);
    db.prepare(
      `INSERT INTO runner_status (id, version, beat_at) VALUES (1, ?, ?)
       ON CONFLICT (id) DO UPDATE SET version = excluded.version, beat_at = excluded.beat_at`,
    ).run(version, clock.now());
    if (news) signal(db, RUNNER.topic, RUNNER.id);
  });
}

/** Whether the runner's last heartbeat is recent. */
export function runnerAlive(db: Db): boolean {
  const beatAt = db.prepare("SELECT beat_at FROM runner_status").pluck().get();
  return typeof beatAt === "number" && clock.now() - beatAt <= SILENT_AFTER;
}
