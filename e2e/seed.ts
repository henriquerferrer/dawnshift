// Fills a data folder for the browser tests, before the app starts on it.

import { signal } from "../src/core/changes.ts";
import { type Db, openDb, write } from "../src/core/db/open.ts";
import { createPairingCode, pairDevice } from "../src/core/devices.ts";
import { beat, RUNNER } from "../src/core/runner-status.ts";
import { databasePath } from "../src/core/settings.ts";

/**
 * `ready`: something for each screen that can show something. `empty`: nothing for any of them.
 * They are the same until a screen shows what is in the database: the first that does adds its rows.
 */
export function seed(dataDir: string, _content: "ready" | "empty"): void {
  const db = openDb(databasePath(dataDir), "normal");
  runnerAnswers(db);
  db.close();
}

/** Pairs a device and returns its token, which is what its cookie holds. */
export function pairedDevice(dataDir: string, name = "Test browser"): string {
  const db = openDb(databasePath(dataDir), "normal");
  const result = pairDevice(db, { code: createPairingCode(db), name, address: "seed" });
  db.close();
  if (!result.ok) throw new Error(result.reason);
  return result.token;
}

/** As the runner does it, so that the app takes it to be alive for the next 30 seconds. */
export function runnerAnswers(db: Db): void {
  beat(db, "test");
}

/** The last heartbeat was long ago. */
export function runnerIsSilent(db: Db): void {
  write(db, () => {
    db.prepare("UPDATE runner_status SET beat_at = 0").run();
    signal(db, RUNNER.topic, RUNNER.id);
  });
}
