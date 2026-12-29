// The alerts about runs: a question, a run that is stuck, and a run that has finished. Each is saved
// with the change it is about, once for each device, and sent from there.
import { removeSubscription, type Subscription, subscriptions } from "../../core/alerts.ts";
import { clock } from "../../core/clock.ts";
import type { Alert, Status } from "../../core/contract.ts";
import { type Db, write } from "../../core/db/open.ts";
import type { Run } from "../../core/runs.ts";
import type { Send } from "./send.ts";

type Kind = "question" | "stuck" | "finished";

/** The changes of a run that the owner hears of. */
const KINDS: Partial<Record<Status, Kind>> = {
  waiting_answer: "question",
  stuck: "stuck",
  merged: "finished",
};

const MINUTE = 60_000;
/** How long to wait after each failure to send. After the last of these it is an hour each time. */
const TRY_AGAIN_AFTER: readonly number[] = [MINUTE, 5 * MINUTE, 15 * MINUTE];
const HOUR = 60 * MINUTE;
/** About a day. */
const MOST_TRIES = 24;
/** The most characters of a question or a reason. */
const LONGEST = 120;

/** For the loop, in the `write` that gave the run a new status, and saved the question if it asked one. */
export function saveAlerts(db: Db, { id, status }: Run): void {
  const kind = KINDS[status];
  if (!kind) return;
  db.prepare(
    `INSERT INTO alerts (subscription_id, run_id, kind, question_id, next_at)
     SELECT id, @run, @kind,
       iif(@kind = 'question', (SELECT max(id) FROM questions WHERE run_id = @run), NULL), @now
     FROM push_subscriptions ORDER BY id`,
  ).run({ run: id, kind, now: clock.now() });
}

/** An alert that is due, with what it is about and where it goes. */
type Due = Pick<Run, "feature_id" | "feature_title" | "status" | "reason"> & {
  id: number;
  run_id: number;
  kind: Kind;
  tries: number;
  subscription_id: number;
  /** The question, unless it was answered or the run was stopped. */
  prompt: string | null;
};

export class Alerts {
  readonly #db: Db;
  readonly #send: Send;
  /** The subscriptions that an alert is on its way to. */
  readonly #busy = new Set<number>();

  constructor(db: Db, send: Send) {
    this.#db = db;
    this.#send = send;
  }

  /** Sends what is due, one alert at a time to each device. Belongs in a timer. */
  look(): void {
    const due = this.#due();
    if (due.length === 0) return;
    const to = new Map(subscriptions(this.#db).map((found) => [found.id, found]));
    for (const row of due) {
      const subscription = to.get(row.subscription_id);
      if (!subscription || this.#busy.has(row.subscription_id)) continue;
      if (isOver(row)) this.#forget(row.id);
      else void this.#try(row, subscription);
    }
  }

  #due(): Due[] {
    return this.#db
      .prepare<[number], Due>(
        `SELECT alerts.id, alerts.run_id, kind, tries, subscription_id,
           feature_id, feature_title, status, reason,
           iif(answer IS NULL AND closed_at IS NULL, prompt, NULL) AS prompt
         FROM alerts JOIN runs ON runs.id = alerts.run_id
           LEFT JOIN questions ON questions.id = question_id
         WHERE next_at <= ? ORDER BY alerts.id`,
      )
      .all(clock.now());
  }

  async #try(row: Due, to: Subscription): Promise<void> {
    this.#busy.add(to.id);
    // When the runner dies right after this, the next one sends the alert again. The device then
    // shows the second in place of the first, because they have the same tag.
    const problem = await this.#deliver(to, about(row));
    this.#busy.delete(to.id);
    if (problem === undefined) this.#forget(row.id);
    else this.#putOff(row, to, problem);
    this.look();
  }

  /** Returns why it did not work, if it may work later. */
  async #deliver(to: Subscription, alert: Alert): Promise<string | undefined> {
    try {
      const { endpoint, keys } = to;
      const result = await this.#send({ endpoint, keys }, alert);
      if (result === "sent") return undefined;
      removeSubscription(this.#db, to.id, endpoint);
      // It is there still when the device got a new address in the meantime.
      const moved = subscriptions(this.#db).some(({ id }) => id === to.id);
      return moved ? "its address has changed" : undefined;
    } catch (error) {
      return (error as Error).message;
    }
  }

  #forget(id: number): void {
    write(this.#db, () => this.#db.prepare("DELETE FROM alerts WHERE id = ?").run(id));
  }

  #putOff({ id, tries }: Due, { name }: Subscription, problem: string): void {
    if (tries + 1 === MOST_TRIES) {
      console.error(`an alert for ${name} is given up after ${MOST_TRIES} tries: ${problem}`);
      this.#forget(id);
      return;
    }
    const next = clock.now() + (TRY_AGAIN_AFTER[tries] ?? HOUR);
    write(this.#db, () =>
      this.#db
        .prepare("UPDATE alerts SET tries = tries + 1, next_at = ? WHERE id = ?")
        .run(next, id),
    );
  }

  /** Sends a test alert to each device that gets alerts. Throws with what went wrong for which. */
  async sendTest(): Promise<{ sent: number }> {
    const to = subscriptions(this.#db);
    if (to.length === 0) {
      throw new Error("no device gets alerts yet. Turn them on on the Project screen of a device");
    }
    const alert: Alert = {
      title: "Test alert",
      body: "This is how Dawnshift tells you that a run needs you or has finished.",
      url: "/",
      tag: `test-${clock.now()}`,
    };
    const problems = await Promise.all(
      to.map(async (device) => {
        const problem = await this.#deliver(device, alert);
        if (problem !== undefined) return `${device.name} did not get it: ${problem}`;
        return subscriptions(this.#db).some(({ id }) => id === device.id)
          ? undefined
          : `${device.name} does not get alerts any more, so turn them on there again`;
      }),
    );
    const found = problems.filter((problem) => problem !== undefined);
    if (found.length > 0) throw new Error(found.join("\n"));
    return { sent: to.length };
  }
}

/** Whether there is nothing to tell any more, because the owner has seen to it already. */
function isOver({ kind, status, prompt }: Due): boolean {
  if (kind === "question") return prompt === null;
  return kind === "stuck" && status !== "stuck";
}

function about({ id, run_id, kind, feature_id, feature_title, reason, prompt }: Due): Alert {
  const tag = `alert-${id}`;
  const run = `/runs/${run_id}`;
  switch (kind) {
    case "question":
      return {
        title: `${feature_id} has a question`,
        body: cut(prompt ?? ""),
        url: "/waiting",
        tag,
      };
    case "stuck":
      return { title: `${feature_id} is stuck`, body: feature_title, url: run, tag };
    case "finished": {
      const body = reason === null ? feature_title : `${feature_title}\n${cut(reason)}`;
      return { title: `${feature_id} is finished`, body, url: run, tag };
    }
  }
}

/** Goes by whole characters, because half of one cannot be shown. */
function cut(text: string): string {
  const characters = [...text];
  return characters.length > LONGEST ? `${characters.slice(0, LONGEST).join("")}…` : text;
}
