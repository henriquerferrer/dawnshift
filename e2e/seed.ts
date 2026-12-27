// Fills a data folder for the browser tests, before the app starts on it.

import { signal } from "../src/core/changes.ts";
import { type Db, openDb, write } from "../src/core/db/open.ts";
import { beat, RUNNER } from "../src/core/runner-status.ts";
import { databasePath } from "../src/core/settings.ts";

/** `ready`: something for each screen that can show something. `empty`: nothing for any of them. */
export function seed(dataDir: string, content: "ready" | "empty"): void {
  if (content === "ready") {
    throw new Error("no screen shows anything yet: the first that does adds its rows here");
  }
  const db = openDb(databasePath(dataDir), "normal");
  runnerAnswers(db);
  db.close();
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
