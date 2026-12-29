import type { EventKind, Stage, Status } from "./contract.ts";
import type { Db } from "./db/open.ts";

/** A row of `runs`. Times are epoch milliseconds, and 1 stands for yes. */
export type Run = {
  id: number;
  project_id: string;
  feature_id: string;
  feature_title: string;
  /** The whole item file, as it was at the start. */
  feature_body: string;
  stage: Stage;
  status: Status;
  /** How many tries of this stage have failed. */
  attempts: number;
  /** Whether the work of this stage was returned to its agent already. */
  sent_back: 0 | 1;
  /** How many `fix` stages there were since the start or the last Retry. */
  fix_rounds: number;
  /** The commit that the last `review` stage approved as a whole. */
  reviewed_sha: string | null;
  /** GitHub's time of Dawnshift's last push. */
  pushed_at: number | null;
  session_id: string | null;
  branch: string | null;
  workspace: string | null;
  pr_number: number | null;
  head_sha: string | null;
  /** When a wait for the Claude plan is over, or the next try of a stage that failed is due. */
  resume_at: number | null;
  /** Whether the owner asked for a stop. A run that merged all the same keeps it. */
  stop_requested: 0 | 1;
  /** Why the run has the status it has. Empty when there is nothing to say. */
  reason: string | null;
  started_at: number;
  ended_at: number | null;
};

/** A row of `run_events`. */
export type RunEvent = {
  id: number;
  run_id: number;
  at: number;
  /** The stage in which it happened. */
  stage: Stage;
  kind: EventKind;
  text: string;
  detail: string | null;
};

/** A run with its events, oldest first. */
export function readRun(db: Db, id: number): { run: Run; events: RunEvent[] } | undefined {
  // One transaction, so that the events are those of the run as it is read.
  return db.transaction(() => {
    const run = db.prepare<[number], Run>("SELECT * FROM runs WHERE id = ?").get(id);
    if (!run) return undefined;
    const events = db
      .prepare<[number], RunEvent>("SELECT * FROM run_events WHERE run_id = ? ORDER BY id")
      .all(id);
    return { run, events };
  })();
}

/** What a list of runs shows of each. */
export type RunSummary = Pick<
  Run,
  "id" | "feature_id" | "feature_title" | "stage" | "status" | "reason" | "started_at" | "ended_at"
>;

/** The runs of a project, newest first. */
export function readRuns(db: Db, projectId: string): RunSummary[] {
  return db
    .prepare<[string], RunSummary>(
      `SELECT id, feature_id, feature_title, stage, status, reason, started_at, ended_at
       FROM runs WHERE project_id = ? ORDER BY id DESC`,
    )
    .all(projectId);
}

/** The features of a project that a run has merged after `time`. */
export function mergedAfter(db: Db, projectId: string, time: number): string[] {
  return db
    .prepare<[string, number], string>(
      "SELECT feature_id FROM runs WHERE project_id = ? AND status = 'merged' AND ended_at > ?",
    )
    .pluck()
    .all(projectId, time);
}

/** The run that has not ended, if there is one. The database allows one at a time. */
export function openRun(db: Db): Run | undefined {
  return db.prepare<[], Run>("SELECT * FROM runs WHERE ended_at IS NULL").get();
}

/** The run that `/runs` leads to: the open one, else the latest. */
export function runToShow(db: Db): number | undefined {
  return db
    .prepare<[], number>("SELECT id FROM runs ORDER BY ended_at IS NOT NULL, id DESC LIMIT 1")
    .pluck()
    .get();
}
