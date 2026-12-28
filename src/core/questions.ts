// What the app does with the questions of agents. The runner saves, sends and closes them.
import { signal } from "./changes.ts";
import { clock } from "./clock.ts";
import { type AnswerRequest, type AnswerResult, Question } from "./contract.ts";
import { type Db, write } from "./db/open.ts";
import type { Run } from "./runs.ts";

type About = Pick<Run, "project_id" | "feature_id" | "feature_title" | "stage">;

/** A question whose answer was not sent yet. Times are epoch milliseconds. */
export type OpenQuestion = About & {
  id: number;
  run_id: number;
  prompt: string;
  options: Question["options"];
  asked_at: number;
  /** The answer, if there is one. It can be undone until `send_at`. */
  answer: string | null;
  send_at: number | null;
};

/** `reason`: what it is stuck on. */
export type StuckRun = About & { id: number; reason: string };

export type Waiting = { questions: OpenQuestion[]; stuck: StuckRun[] };

/** How long the owner can undo an answer. */
const UNDO_FOR = 10_000;

/** What needs the owner, oldest first. */
export function readWaiting(db: Db): Waiting {
  const about = "project_id, feature_id, feature_title, stage";
  // One transaction, so that a run is not in both lists, or in neither.
  return db.transaction(() => ({
    questions: db
      .prepare<[], Omit<OpenQuestion, "options"> & { options: string }>(
        `SELECT questions.id, run_id, ${about}, prompt, options, asked_at, answer, send_at
         FROM questions JOIN runs ON runs.id = run_id
         WHERE sent_at IS NULL AND closed_at IS NULL ORDER BY questions.id`,
      )
      .all()
      .map((row) => ({ ...row, options: parseOptions(row.options) })),
    stuck: db
      .prepare<[], StuckRun>(
        `SELECT id, ${about}, reason FROM runs WHERE status = 'stuck' ORDER BY id`,
      )
      .all(),
  }))();
}

/** The column `options`. */
export function parseOptions(saved: string): Question["options"] {
  return Question.shape.options.parse(JSON.parse(saved));
}

/** Saves the owner's answer, which the runner sends once the time to undo it is over. */
export function answerQuestion(db: Db, request: AnswerRequest): AnswerResult {
  return write(db, () => {
    const question = db
      .prepare<[number], { options: string; answer: string | null }>(
        "SELECT options, answer FROM questions WHERE id = ? AND closed_at IS NULL",
      )
      .get(request.id);
    if (!question) return { ok: false, reason: "closed" };
    if (question.answer !== null) return { ok: false, reason: "answered", answer: question.answer };
    if (
      "option" in request &&
      !parseOptions(question.options).some(({ label }) => label === request.option)
    ) {
      return { ok: false, reason: "not_offered" };
    }
    const now = clock.now();
    const answer = "option" in request ? request.option : request.text;
    db.prepare("UPDATE questions SET answer = ?, answered_at = ?, send_at = ? WHERE id = ?").run(
      answer,
      now,
      now + UNDO_FOR,
      request.id,
    );
    signal(db, "question", request.id);
    return { ok: true };
  });
}

/** Takes an answer back. False when there is none, when its time is over, and when the run was stopped. */
export function undoAnswer(db: Db, id: number): boolean {
  return write(db, () => {
    const undone = db
      .prepare(
        `UPDATE questions SET answer = NULL, answered_at = NULL, send_at = NULL
         WHERE id = ? AND send_at > ? AND sent_at IS NULL AND closed_at IS NULL`,
      )
      .run(id, clock.now());
    if (undone.changes === 1) signal(db, "question", id);
    return undone.changes === 1;
  });
}
