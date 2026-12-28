// Fills a data folder for the browser tests, before the app starts on it.

import { signal } from "../src/core/changes.ts";
import type { Question } from "../src/core/contract.ts";
import { type Db, openDb, write } from "../src/core/db/open.ts";
import { createPairingCode, pairDevice } from "../src/core/devices.ts";
import { beat, RUNNER } from "../src/core/runner-status.ts";
import { databasePath } from "../src/core/settings.ts";
import { saveQuestion } from "../src/runner/questions.ts";

/** `ready`: something for each screen that can show something. `empty`: nothing for any of them. */
export function seed(dataDir: string, content: "ready" | "empty"): void {
  const db = openDb(databasePath(dataDir), "normal");
  runnerAnswers(db);
  if (content === "ready") ask(db);
  db.close();
}

export const INVITES: Question = {
  text: "May the run edit the invite test? The new index makes an old test fail, because it creates the same invite twice.",
  options: [
    { label: "No, keep the test", description: "The run looks for another way." },
    { label: "Yes, edit the test (Recommended)", description: "The test then uses two addresses." },
    { label: "Drop the index", description: "Two equal invites stay possible." },
  ],
};

/** A run that waits for an answer, saved the way the runner does it. Returns the question's id. */
export function ask(db: Db, question: Question = INVITES): number {
  return write(db, () => {
    const run = addRun(db, "waiting_answer");
    saveQuestion(db, run, { toolUseId: `toolu_${run}`, question });
    return db
      .prepare<[number], number>("SELECT id FROM questions WHERE run_id = ?")
      .pluck()
      .get(run) as number;
  });
}

/** A run that is stuck. Returns its id. */
export function getStuck(db: Db, reason: string): number {
  return write(db, () => addRun(db, "stuck", reason));
}

function addRun(db: Db, status: "waiting_answer" | "stuck", reason: string | null = null): number {
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO runs
         (project_id, feature_id, feature_title, feature_body, stage, status, reason, started_at)
       VALUES ('caduceus', 'F2.4', 'Invitations can be sent again', '', 'build', ?, ?, ?)`,
    )
    .run(status, reason, Date.now());
  signal(db, "run", Number(lastInsertRowid));
  return Number(lastInsertRowid);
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
