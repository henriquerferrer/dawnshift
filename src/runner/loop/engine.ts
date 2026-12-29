import { isDeepStrictEqual } from "node:util";
import { signal } from "../../core/changes.ts";
import { clock } from "../../core/clock.ts";
import type { Stage, Unfit } from "../../core/contract.ts";
import { type Db, write } from "../../core/db/open.ts";
import { openRun, type Run, type RunEvent, readRun } from "../../core/runs.ts";
import type { Answer } from "../agents/ask-hook.ts";
import type { Fresh } from "../projects/refresh.ts";
import { saveAlerts } from "../push/alerts.ts";
import {
  closeQuestion,
  latestAnswer,
  saveQuestion,
  sendAnswer,
  sentAnswers,
} from "../questions.ts";
import {
  type Change,
  closed,
  type NewEvent,
  next,
  type Outcome,
  resume,
  Stuck,
  stop,
  type Why,
} from "./machine.ts";

/** What a stage may save about its run while it works. */
export type Saves = Partial<
  Pick<
    Run,
    | "sent_back"
    | "reviewed_sha"
    | "pushed_at"
    | "session_id"
    | "branch"
    | "workspace"
    | "pr_number"
    | "head_sha"
  >
>;

export type Context = {
  /** Aborted when the owner stops the run, and when this try is over. Then `save` and `note` throw. */
  signal: AbortSignal;
  save(changes: Saves): void;
  /** Adds an event in plain words. */
  note(text: string, detail?: string): void;
  /** The run's events so far, oldest first. */
  events(): RunEvent[];
  /**
   * The owner's latest answer in this stage, for the agent that asked. Each try of the stage gets
   * it, because the one before may have ended with the agent not told yet.
   */
  answer(): Answer | undefined;
  /** What the owner has answered in this run, in any of its stages, oldest first. */
  answers(): { question: string; answer: string }[];
};

/**
 * Does the work of a stage. A throw counts as `failed`, and a throw of `Stuck` as `stuck`. After `merging`, the `merge` stage is tried
 * again at once, so it does its own waiting between two questions to GitHub.
 */
export type StageRunner = (run: Run, ctx: Context) => Promise<Outcome>;
export type Stages = Readonly<Record<Stage, StageRunner>>;

/** What became of the pull request of a stopped run. `number` is null when there was none. */
export type Left = { kind: "merged"; reason?: string } | { kind: "closed"; number: number | null };

/** Thrown by `start` when it is the feature itself that cannot be started. */
export class UnfitFeature extends Error {
  readonly feature: Unfit;

  constructor(feature: Unfit, message: string) {
    super(message);
    this.feature = feature;
  }
}

const MINUTE = 60_000;

/**
 * Takes the open run through its stages. It is the only code that changes a run. What it goes by is
 * in the database, so a new engine there carries on where the last one ended.
 */
export class Engine {
  readonly #db: Db;
  readonly #stages: Stages;
  readonly #refresh: () => Promise<Fresh>;
  readonly #remove: (run: Run) => Promise<void>;
  readonly #close: (run: Run) => Promise<Left>;
  /** When to look for pull requests that stopped runs left open. At first, for the last runner's. */
  #closeAt = 0;
  #closing: Promise<void> = Promise.resolve();
  /** The tries under way, by run. */
  readonly #tries = new Map<number, AbortController>();
  /** How many times a run has ended here. */
  #ends = 0;

  /**
   * `refresh` reads the project's features again and saves them. `remove` removes the workspace of
   * a run that ended. `close` closes the pull request of a stopped run, unless that has merged.
   */
  constructor(
    db: Db,
    stages: Stages,
    refresh: () => Promise<Fresh>,
    remove: (run: Run) => Promise<void> = async () => {},
    close: (run: Run) => Promise<Left> = async () => ({ kind: "closed", number: null }),
  ) {
    this.#db = db;
    this.#stages = stages;
    this.#refresh = refresh;
    this.#remove = remove;
    this.#close = close;
  }

  /** Begins a run for a feature, if that is ready now and no other run is open. */
  async start(projectId: string, featureId: string): Promise<{ id: number }> {
    let project: Fresh;
    let ends: number;
    do {
      this.#refuseWhileOpen();
      ends = this.#ends;
      project = await this.#refresh();
      // A run that ended during the read may have merged after the features were fetched.
    } while (ends !== this.#ends);
    if (project.id !== projectId) throw new Error(`there is no project ${projectId}`);
    const feature = project.features.find(({ id }) => id === featureId);
    if (!feature) throw new UnfitFeature("missing", `${projectId} has no feature ${featureId}`);
    if (feature.group === "done") throw new UnfitFeature("done", `${featureId} is done already`);
    if (feature.group !== "ready") {
      throw new UnfitFeature("not_ready", `${featureId} is not ready: ${feature.reason}`);
    }

    const id = write(this.#db, () => {
      this.#refuseWhileOpen();
      const saved = this.#db
        .prepare(
          `INSERT INTO runs
             (project_id, feature_id, feature_title, feature_body, stage, status, started_at)
           VALUES (?, ?, ?, ?, 'build', 'running', ?)`,
        )
        .run(projectId, featureId, feature.title, feature.body, clock.now());
      const id = Number(saved.lastInsertRowid);
      this.#tell(id, "build", [{ kind: "started", text: "Started", detail: null }]);
      return id;
    });
    this.#lookSoon();
    return { id };
  }

  #refuseWhileOpen(): void {
    const open = openRun(this.#db);
    if (open) {
      throw new Error(`run ${open.id} is still open: ${open.feature_id} ${open.feature_title}`);
    }
  }

  /** Ends the run now, without waiting for its stage. A run that is stopped already stays so. */
  stop(id: number): void {
    this.#change(id, (run) => {
      if (run.status === "stopped") return undefined;
      closeQuestion(this.#db, id);
      return stop(run, clock.now());
    });
    this.#tries.get(id)?.abort(new Error("the run was stopped"));
    this.#clean(id);
  }

  /** Lets a run that waited go on. It can be part of a larger `write`. */
  resume(id: number, why: Why): void {
    this.#change(id, (run) => resume(run, why));
    this.#lookSoon();
  }

  /** Does what is due for the open run. Belongs in a timer, because nothing else watches the time. */
  look(): void {
    if (this.#closeAt <= clock.now()) this.#closeSoon();
    const run = openRun(this.#db);
    if (!run || this.#tries.has(run.id)) return;
    if (run.resume_at !== null && run.resume_at > clock.now()) return;
    if (run.status === "waiting_usage") this.resume(run.id, "usage_reset");
    if (run.status === "waiting_answer") {
      sendAnswer(this.#db, run.id, () => this.resume(run.id, "answer"));
    }
    if (run.status === "running") void this.#try(run);
  }

  /** Looks once the current code is through, and with it the `write` it may be in. */
  #lookSoon(): void {
    queueMicrotask(() => this.look());
  }

  async #try(run: Run): Promise<void> {
    const controller = new AbortController();
    this.#tries.set(run.id, controller);
    let outcome: Outcome;
    try {
      outcome = await this.#stages[run.stage](run, this.#context(run, controller.signal));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      outcome = { kind: error instanceof Stuck ? "stuck" : "failed", reason };
    }
    this.#tries.delete(run.id);
    // What the stage left behind must not save over what comes next.
    controller.abort(new Error("this try is over"));
    this.#change(run.id, (now) => this.#after(now, outcome));
    this.#clean(run.id);
    this.look();
  }

  /** Sees to what a run that ended leaves behind, unless a stage still works on it. */
  #clean(id: number): void {
    const run = readRun(this.#db, id)?.run;
    if (!run || run.ended_at === null || this.#tries.has(id)) return;
    this.#remove(run).catch((error: Error) => {
      console.error(`the workspace of run ${id} is still there: ${error.message}`);
    });
    if (run.status === "stopped") this.#closeSoon();
  }

  #closeSoon(): void {
    this.#closeAt = Number.POSITIVE_INFINITY;
    this.#closing = this.#closing.then(() => this.#closeStopped());
  }

  /** Closes what stopped runs left open on GitHub. A failure is tried again after a minute. */
  async #closeStopped(): Promise<void> {
    for (const id of this.#notClosed()) {
      const run = readRun(this.#db, id)?.run;
      // A stage at work can still open one. This is done again when it is over.
      if (!run || this.#tries.has(id)) continue;
      try {
        const left = await this.#close(run);
        this.#change(id, (now) =>
          left.kind === "merged" ? this.#after(now, left) : closed(now, left.number),
        );
        if (left.kind === "merged") this.#clean(id);
      } catch (error) {
        const reason = (error as Error).message;
        console.error(`the pull request of run ${id} is still open: ${reason}`);
        this.#closeAt = clock.now() + MINUTE;
      }
    }
  }

  /** The stopped runs that got as far as GitHub, and whose end there is not saved. */
  #notClosed(): number[] {
    return this.#db
      .prepare<[], number>(
        `SELECT id FROM runs WHERE status = 'stopped'
           AND (stage IN ('publish', 'checks', 'merge')
             OR id IN (SELECT run_id FROM run_events WHERE stage = 'publish'))
           AND id NOT IN (SELECT run_id FROM run_events WHERE kind = 'closed')
         ORDER BY id`,
      )
      .pluck()
      .all();
  }

  #context(run: Run, signal: AbortSignal): Context {
    const { id } = run;
    return {
      signal,
      save: (changes) => {
        signal.throwIfAborted();
        this.#change(id, (run) => ({ run: { ...run, ...changes }, events: [] }));
      },
      note: (text, detail) => {
        signal.throwIfAborted();
        const events = [{ kind: "note", text, detail: detail ?? null }] as const;
        this.#change(id, (run) => ({ run, events }));
      },
      events: () => readRun(this.#db, id)?.events ?? [],
      answer: () => latestAnswer(this.#db, run),
      answers: () => sentAnswers(this.#db, id),
    };
  }

  #after(run: Run, outcome: Outcome): Change | undefined {
    // Stopped in the meantime. Only a merge still counts, because GitHub has done it.
    if (run.status === "stopped" && outcome.kind !== "merged") return undefined;
    const facts = { now: clock.now(), foundIn: this.#foundIn(run.id) };
    try {
      const change = next(run, outcome, facts);
      if (outcome.kind === "asked") saveQuestion(this.#db, run.id, outcome);
      return change;
    } catch (error) {
      // A mistake in the stage, which another try would make again.
      return next(run, { kind: "stuck", reason: (error as Error).message }, facts);
    }
  }

  /** The stage that had the latest findings. */
  #foundIn(id: number): Stage | undefined {
    return this.#db
      .prepare<[number], Stage>(
        "SELECT stage FROM run_events WHERE run_id = ? AND kind = 'findings' ORDER BY id DESC",
      )
      .pluck()
      .get(id);
  }

  /** Saves what `fn` makes of the run as it is now, unless that is nothing. */
  #change(id: number, fn: (run: Run) => Change | undefined): void {
    const ended = write(this.#db, () => {
      const before = readRun(this.#db, id)?.run;
      if (!before) throw new Error(`there is no run ${id}`);
      const change = fn(before);
      if (!change || (change.events.length === 0 && isDeepStrictEqual(change.run, before))) {
        return false;
      }
      const columns = Object.keys(before).map((column) => `${column} = @${column}`);
      this.#db.prepare(`UPDATE runs SET ${columns.join(", ")} WHERE id = @id`).run(change.run);
      if (change.run.status !== before.status) saveAlerts(this.#db, change.run);
      this.#tell(id, before.stage, change.events);
      return change.run.ended_at !== null && change.run.status !== before.status;
    });
    if (!ended) return;
    this.#ends++;
    // When this process dies first, the next one does it: the runner refreshes when it starts.
    this.#refresh().catch((error: Error) => console.error(error.message));
  }

  /** Saves the events of a change, and signals it. */
  #tell(id: number, stage: Stage, events: readonly NewEvent[]): void {
    const save = this.#db.prepare(
      "INSERT INTO run_events (run_id, at, stage, kind, text, detail) VALUES (?, ?, ?, ?, ?, ?)",
    );
    for (const { kind, text, detail } of events) {
      save.run(id, clock.now(), stage, kind, text, detail);
    }
    signal(this.#db, "run", id);
  }
}
