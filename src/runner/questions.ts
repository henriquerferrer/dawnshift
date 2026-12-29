// What the loop does with the questions of agents. The owner answers them in the app.
import { signal } from "../core/changes.ts";
import { clock } from "../core/clock.ts";
import type { Question } from "../core/contract.ts";
import { type Db, write } from "../core/db/open.ts";
import { parseOptions } from "../core/questions.ts";
import type { Run } from "../core/runs.ts";
import type { Answer } from "./agents/ask-hook.ts";

const OPEN = "sent_at IS NULL AND closed_at IS NULL";

/** Belongs in the `write` that makes the run wait. */
export function saveQuestion(
  db: Db,
  runId: number,
  { toolUseId, question }: { toolUseId: string; question: Question },
): void {
  write(db, () => {
    const saved = db
      .prepare(
        `INSERT INTO questions (run_id, tool_use_id, prompt, options, asked_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(runId, toolUseId, question.text, JSON.stringify(question.options), clock.now());
    signal(db, "question", Number(saved.lastInsertRowid));
  });
}

/** Belongs in the `write` that stops the run. */
export function closeQuestion(db: Db, runId: number): void {
  write(db, () => {
    const id = db
      .prepare<[number, number], number>(
        `UPDATE questions SET closed_at = ? WHERE run_id = ? AND ${OPEN} RETURNING id`,
      )
      .pluck()
      .get(clock.now(), runId);
    if (id !== undefined) signal(db, "question", id);
  });
}

/**
 * Marks the run's answer as sent, if it is due, and calls `goOn` in the same transaction, so that
 * the one is not saved without the other.
 */
export function sendAnswer(db: Db, runId: number, goOn: () => void): void {
  const due = `run_id = ? AND ${OPEN} AND send_at <= ?`;
  // The loop asks twice a second, for days, and `write` would hold up the app each time.
  if (!db.prepare(`SELECT 1 FROM questions WHERE ${due}`).get(runId, clock.now())) return;
  write(db, () => {
    const now = clock.now();
    const id = db
      .prepare<[number, number, number], number>(
        `UPDATE questions SET sent_at = ? WHERE ${due} RETURNING id`,
      )
      .pluck()
      .get(now, runId, now);
    if (id === undefined) return;
    signal(db, "question", id);
    goOn();
  });
}

/** The latest answer that was sent to the run, unless another stage has ended since then. */
export function latestAnswer(db: Db, { id, stage }: Run): Answer | undefined {
  const row = db
    .prepare<
      { id: number; stage: string },
      { tool_use_id: string; prompt: string; options: string; answer: string }
    >(
      `SELECT tool_use_id, prompt, options, answer FROM questions
       WHERE run_id = @id AND sent_at IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM run_events WHERE run_id = @id AND stage <> @stage AND id > (
           SELECT max(id) FROM run_events WHERE run_id = @id AND kind = 'answer'
         )
       )
       ORDER BY id DESC LIMIT 1`,
    )
    .get({ id, stage });
  return (
    row && {
      toolUseId: row.tool_use_id,
      question: { text: row.prompt, options: parseOptions(row.options) },
      text: row.answer,
    }
  );
}

/** What the owner has answered in the run, as far as it was sent, oldest first. */
export function sentAnswers(db: Db, runId: number): { question: string; answer: string }[] {
  return db
    .prepare<[number], { question: string; answer: string }>(
      `SELECT prompt AS question, answer FROM questions
       WHERE run_id = ? AND sent_at IS NOT NULL ORDER BY id`,
    )
    .all(runId);
}
