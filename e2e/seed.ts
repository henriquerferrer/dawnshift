// Fills a data folder for the browser tests, before the app starts on it.

import { writeFileSync } from "node:fs";
import { signal } from "../src/core/changes.ts";
import type { EventKind, Feature, Question } from "../src/core/contract.ts";
import { type Db, openDb, write } from "../src/core/db/open.ts";
import { createPairingCode, pairDevice } from "../src/core/devices.ts";
import { saveFeatures } from "../src/core/features.ts";
import { projectsPath } from "../src/core/project.ts";
import { beat, RUNNER } from "../src/core/runner-status.ts";
import type { Run, RunEvent } from "../src/core/runs.ts";
import { databasePath } from "../src/core/settings.ts";
import { saveQuestion } from "../src/runner/questions.ts";

/** `ready`: something for each screen that can show something. `empty`: nothing for any of them. */
export function seed(dataDir: string, content: "ready" | "empty"): void {
  const db = openDb(databasePath(dataDir), "normal");
  runnerAnswers(db);
  addProject(dataDir);
  const features = content === "ready" ? [READY, NOT_READY] : [];
  saveFeatures(db, "caduceus", { features });
  if (content === "ready") ask(db);
  db.close();
}

/** Describes the project to the app and the runner. `repo` is where the runner fetches it from. */
export function addProject(dataDir: string, repo = "/nowhere"): void {
  const project = {
    id: "caduceus",
    name: "Caduceus",
    repo,
    defaultBranch: "main",
    checkout: "checkouts/caduceus",
    allowedHosts: [],
  };
  writeFileSync(projectsPath(dataDir), JSON.stringify([project]));
}

export const READY: Feature = {
  id: "F2.5",
  title: "An invitation says when it expires",
  group: "ready",
  reason: null,
  body: `---
id: F2.5
title: An invitation says when it expires
status: todo
---

# F2.5 — An invitation says when it expires

Asked for by two clinics.

## Spec
- **Surface:** \`internal/invites/\`, and
  the email that goes out.
- **Out of scope:** reminders.

## Acceptance
- the email names the day.
`,
};

export const NOT_READY: Feature = {
  id: "F2.6",
  title: "An expired invitation can be renewed",
  group: "not_ready",
  reason: "waits for F2.5",
  body: "",
};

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
    const run = addRun(db, { status: "waiting_answer" });
    saveQuestion(db, run, { toolUseId: `toolu_${run}`, question });
    return db
      .prepare<[number], number>("SELECT id FROM questions WHERE run_id = ?")
      .pluck()
      .get(run) as number;
  });
}

/** A run that is stuck. Returns its id. */
export function getStuck(db: Db, reason: string, featureId = "F2.4"): number {
  return addRun(db, { status: "stuck", reason, feature_id: featureId });
}

/** Saves a run and that it started, as the runner does. Returns its id. */
export function addRun(db: Db, columns: Partial<Run> = {}): number {
  const row = {
    project_id: "caduceus",
    feature_id: "F2.4",
    feature_title: "Invitations can be sent again",
    feature_body: "",
    stage: "build",
    status: "running",
    started_at: Date.now(),
    ...columns,
  };
  const names = Object.keys(row);
  const sql = `INSERT INTO runs (${names}) VALUES (${names.map((name) => `@${name}`)})`;
  return write(db, () => {
    const id = Number(db.prepare(sql).run(row).lastInsertRowid);
    addEvent(db, id, "started", "Started", { stage: "build", at: row.started_at });
    return id;
  });
}

/** Changes a run, as the runner does. */
export function changeRun(db: Db, id: number, columns: Partial<Run>): void {
  write(db, () => {
    const changes = Object.keys(columns).map((name) => `${name} = @${name}`);
    db.prepare(`UPDATE runs SET ${changes} WHERE id = @id`).run({ ...columns, id });
    signal(db, "run", id);
  });
}

/** Ends a run. */
export function endRun(db: Db, id: number, status: "merged" | "stopped"): void {
  changeRun(db, id, { status, reason: null, ended_at: Date.now() });
}

export function addEvent(
  db: Db,
  run: number,
  kind: EventKind,
  text: string,
  { stage = "build", detail = null, at = Date.now() }: Partial<RunEvent> = {},
): void {
  write(db, () => {
    db.prepare(
      "INSERT INTO run_events (run_id, at, stage, kind, text, detail) VALUES (?, ?, ?, ?, ?, ?)",
    ).run(run, at, stage, kind, text, detail);
    signal(db, "run", run);
  });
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
