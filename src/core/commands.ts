import { signal } from "./changes.ts";
import { clock } from "./clock.ts";
import { CommandAnswer } from "./contract.ts";
import { type Db, write } from "./db/open.ts";

export type Command = { id: number; kind: string; payload: unknown };

const EXPIRES_AFTER = 60_000;
/** Nobody has claimed it, taken it back or let it expire. */
const OPEN = "claimed_at IS NULL AND withdrawn_at IS NULL AND answered_at IS NULL";

/** Asks the runner to do something. Returns the id under which its answer will be found. */
export function sendCommand(db: Db, kind: string, payload: unknown = null): number {
  return write(db, () => {
    const saved = db
      .prepare("INSERT INTO commands (kind, payload, sent_at) VALUES (?, ?, ?)")
      .run(kind, JSON.stringify(payload), clock.now());
    return Number(saved.lastInsertRowid);
  });
}

/** Takes a command back. False when the runner has it already, or has answered it. */
export function withdrawCommand(db: Db, id: number): boolean {
  return write(db, () => {
    const update = db.prepare(`UPDATE commands SET withdrawn_at = ? WHERE id = ? AND ${OPEN}`);
    return update.run(clock.now(), id).changes === 1;
  });
}

/**
 * For a page that waited long enough: takes the command back if nobody has claimed it. Gives the
 * answer if there is one, and undefined while the runner works on it. Unlike `withdrawCommand`, it
 * can be asked again after its reply was lost.
 */
export function settleCommand(db: Db, id: number): "withdrawn" | CommandAnswer | undefined {
  return write(db, () => {
    withdrawCommand(db, id);
    const withdrawn = db.prepare("SELECT withdrawn_at FROM commands WHERE id = ?").pluck().get(id);
    return typeof withdrawn === "number" ? "withdrawn" : readAnswer(db, id);
  });
}

export function readAnswer(db: Db, id: number): CommandAnswer | undefined {
  const answer = db.prepare("SELECT answer FROM commands WHERE id = ?").pluck().get(id);
  return typeof answer === "string" ? CommandAnswer.parse(JSON.parse(answer)) : undefined;
}

/** For the runner: takes the oldest open command, after refusing those that waited too long. */
export function claimCommand(db: Db): Command | undefined {
  return write(db, () => {
    const now = clock.now();
    // A stop does not expire: the owner still wants it when the runner is back.
    const expired = db
      .prepare<[number], number>(
        `SELECT id FROM commands WHERE ${OPEN} AND kind <> 'stop' AND sent_at < ?`,
      )
      .pluck()
      .all(now - EXPIRES_AFTER);
    for (const id of expired) answerCommand(db, id, { ok: false, reason: "expired, try again" });

    const next = db
      .prepare<[], { id: number; kind: string; payload: string }>(
        `SELECT id, kind, payload FROM commands WHERE ${OPEN} ORDER BY id LIMIT 1`,
      )
      .get();
    if (!next) return undefined;
    db.prepare("UPDATE commands SET claimed_at = ? WHERE id = ?").run(now, next.id);
    return { ...next, payload: JSON.parse(next.payload) };
  });
}

/** For the runner. The first answer stands. */
export function answerCommand(db: Db, id: number, answer: CommandAnswer): void {
  write(db, () => {
    const saved = db
      .prepare(
        "UPDATE commands SET answered_at = ?, answer = ? WHERE id = ? AND answered_at IS NULL",
      )
      .run(clock.now(), JSON.stringify(answer), id);
    if (saved.changes === 1) signal(db, "command", id);
  });
}

/** For the runner, when it starts: deals with what an earlier one claimed and did not answer. */
export function recoverCommands(db: Db): void {
  write(db, () => {
    const unanswered = "claimed_at IS NOT NULL AND answered_at IS NULL";
    db.prepare(`UPDATE commands SET claimed_at = NULL WHERE ${unanswered} AND kind = 'stop'`).run();
    const interrupted = db
      .prepare<[], number>(`SELECT id FROM commands WHERE ${unanswered}`)
      .pluck()
      .all();
    for (const id of interrupted) {
      answerCommand(db, id, { ok: false, reason: "interrupted, try again" });
    }
  });
}
