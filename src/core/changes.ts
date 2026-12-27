import { clock } from "./clock.ts";
import type { Signal, Topic } from "./contract.ts";
import { type Db, openReader } from "./db/open.ts";

const KEEP = 60 * 60_000;
const LOOK_EVERY = 500;

/**
 * Tells every watcher, in every program, that something changed. It belongs in the same `write` as
 * the change itself, so that the two are saved together or not at all.
 */
export function signal(db: Db, topic: Topic, id: string | number): void {
  const now = clock.now();
  db.prepare("DELETE FROM changes WHERE at < ?").run(now - KEEP);
  db.prepare("INSERT INTO changes (topic, id, at) VALUES (?, ?, ?)").run(topic, String(id), now);
}

/** Calls `fn` for each signal saved from now on, by any program. Returns a way to stop. */
export function watchChanges(db: Db, fn: (signal: Signal) => void): () => void {
  // A connection of its own: `data_version` does not change for writes made on the same one.
  const reader = openReader(db);
  const dataVersion = () => reader.pragma("data_version", { simple: true });
  const later = reader.prepare<[number], Signal & { seq: number }>(
    "SELECT seq, topic, id FROM changes WHERE seq > ? ORDER BY seq",
  );
  let version = dataVersion();
  let last = reader
    .prepare<[], number>("SELECT coalesce(max(seq), 0) FROM changes")
    .pluck()
    .get() as number;

  const timer = setInterval(() => {
    const current = dataVersion();
    if (current === version) return;
    version = current;
    for (const { seq, topic, id } of later.all(last)) {
      last = seq;
      fn({ topic, id });
    }
  }, LOOK_EVERY);
  return () => {
    clearInterval(timer);
    reader.close();
  };
}
