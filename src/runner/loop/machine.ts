// What becomes of a run. Pure: the engine reads the row, asks here, and saves the answer.
import type { EventKind, Question, Stage, Status } from "../../core/contract.ts";
import type { Run } from "../../core/runs.ts";

/** A finding that the fixer left as it was, and why. */
export type Dismissal = { finding: string; reason: string };

/** How a try of a stage ended. */
export type Outcome =
  | { kind: "done"; dismissed?: readonly Dismissal[] }
  | { kind: "findings"; findings: readonly [string, ...string[]] }
  | { kind: "nothing_to_fix"; reason: string; dismissed?: readonly Dismissal[] }
  /** `toolUseId`: the agent's call that waits for the answer. */
  | { kind: "asked"; toolUseId: string; question: Question }
  /** `resumeAt`: when the plan can be used again, or null when Claude did not say. */
  | { kind: "usage_limit"; resumeAt: number | null }
  | { kind: "behind" }
  | { kind: "merging" }
  | { kind: "merged"; reason?: string }
  /** Worth trying again. */
  | { kind: "failed"; reason: string }
  /** Trying again will not help. */
  | { kind: "stuck"; reason: string };

/** Thrown by a stage when trying again will not help. */
export class Stuck extends Error {}

/** Why a run that waited goes on. */
export type Why = "answer" | "usage_reset" | "retry";

export type NewEvent = { kind: EventKind; text: string; detail: string | null };
export type Change = { run: Run; events: readonly NewEvent[] };

const MINUTE = 60_000;
/** How long to wait after the first and the second failure of a stage. */
const TRY_AGAIN_AFTER: readonly number[] = [MINUTE, 5 * MINUTE];
const FIX_ROUNDS = 5;
/** When Claude does not say when the plan can be used again. */
const USAGE_WAIT = 30 * MINUTE;

/** The stage that follows. `failed` and `stuck` are not here: each stage can end so, and keeps its place. */
const PATH: Readonly<Record<Stage, Partial<Record<Outcome["kind"], Stage>>>> = {
  build: { done: "review", asked: "build", usage_limit: "build" },
  review: { done: "publish", findings: "fix", usage_limit: "review" },
  fix: { done: "review", nothing_to_fix: "checks", asked: "fix", usage_limit: "fix" },
  publish: { done: "checks", findings: "fix" },
  checks: { findings: "fix", behind: "publish", merging: "merge", merged: "checks" },
  merge: { findings: "fix", behind: "publish", merging: "merge", merged: "merge" },
};

const WAITS: Readonly<Record<Why, Status>> = {
  answer: "waiting_answer",
  usage_reset: "waiting_usage",
  retry: "stuck",
};

/**
 * The run after a try of its stage. `foundIn` is the stage whose findings led to the current `fix`.
 * Throws for an outcome that the run's stage or status does not allow.
 */
export function next(
  run: Run,
  outcome: Outcome,
  { now, foundIn }: { now: number; foundIn: Stage | undefined },
): Change {
  // A stopped run whose pull request merged after all, whatever stage it was stopped in.
  if (run.status === "stopped" && outcome.kind === "merged") return merged(run, outcome, now);
  if (run.status !== "running") {
    throw new Error(`run ${run.id} is ${run.status}, so its stage cannot end`);
  }
  if (outcome.kind === "stuck") return stuck(run, outcome.reason);
  if (outcome.kind === "failed") return failed(run, outcome.reason, now);

  const stage = PATH[run.stage][outcome.kind];
  const checkFailed = foundIn === "checks" || foundIn === "merge";
  if (!stage || (outcome.kind === "nothing_to_fix" && !checkFailed)) {
    throw new Error(`the ${run.stage} stage cannot end with ${outcome.kind}`);
  }
  const there: Run = {
    ...run,
    stage,
    ...(stage !== run.stage && { attempts: 0, sent_back: 0 }),
    resume_at: null,
    reason: null,
  };
  switch (outcome.kind) {
    case "done":
      return {
        run: there,
        events: [...dismissals(outcome), event("done", DONE[run.stage])],
      };
    case "findings": {
      const findings = outcome.findings.join("\n");
      const found = event("findings", findingsText(run.stage, outcome.findings.length), findings);
      if (run.fix_rounds === FIX_ROUNDS) {
        const end = stuck(run, findings, `Still not right after ${FIX_ROUNDS} rounds of fixes`);
        return { run: end.run, events: [found, ...end.events] };
      }
      return { run: { ...there, fix_rounds: run.fix_rounds + 1 }, events: [found] };
    }
    case "nothing_to_fix":
      return {
        run: there,
        events: [
          ...dismissals(outcome),
          event("nothing_to_fix", "Nothing to fix, so the check runs again", outcome.reason),
        ],
      };
    case "asked":
      return {
        run: { ...there, status: "waiting_answer" },
        events: [event("asked", "Asked you a question")],
      };
    case "usage_limit": {
      // A time that is over would start the stage again at once, into the same limit.
      const said = outcome.resumeAt !== null && outcome.resumeAt > now ? outcome.resumeAt : null;
      return {
        run: { ...there, status: "waiting_usage", resume_at: said ?? now + USAGE_WAIT },
        events: [event("usage_limit", "The Claude plan is used up for now")],
      };
    }
    case "behind":
      return {
        run: there,
        events: [event("behind", "The project has moved on, so its changes come in first")],
      };
    case "merging":
      return {
        run: there,
        events: stage === run.stage ? [] : [event("merging", "The checks passed, so it merges")],
      };
    case "merged":
      return merged(there, outcome, now);
  }
}

/** A run that waited goes on with the stage it was in. Throws when it does not wait for that. */
export function resume(run: Run, why: Why): Change {
  if (run.status !== WAITS[why]) {
    throw new Error(`run ${run.id} is ${run.status}, not ${WAITS[why]}`);
  }
  return {
    run: {
      ...run,
      status: "running",
      resume_at: null,
      reason: null,
      ...(why === "retry" && { attempts: 0, sent_back: 0, fix_rounds: 0 }),
    },
    events: [event(why, RESUMED[why])],
  };
}

/** The owner's Stop. Throws when the run has ended. */
export function stop(run: Run, now: number): Change {
  if (run.status === "stopped" || run.status === "merged") {
    throw new Error(`run ${run.id} is ${run.status} already`);
  }
  return {
    run: {
      ...run,
      status: "stopped",
      stop_requested: 1,
      resume_at: null,
      reason: null,
      ended_at: now,
    },
    events: [event("stopped", "Stopped")],
  };
}

/** A stopped run has no open pull request any more. `number` is null when there never was one. */
export function closed(run: Run, number: number | null): Change {
  const text =
    number === null ? "There was no pull request to close" : `Closed the pull request #${number}`;
  return { run, events: [event("closed", text)] };
}

function merged(run: Run, { reason = null }: { reason?: string | null }, now: number): Change {
  return {
    run: { ...run, status: "merged", reason, ended_at: now },
    events: [event("merged", "Merged", reason)],
  };
}

function stuck(run: Run, reason: string, text = "Stuck"): Change {
  return {
    run: { ...run, status: "stuck", resume_at: null, reason },
    events: [event("stuck", text, reason)],
  };
}

function failed(run: Run, reason: string, now: number): Change {
  const wait = TRY_AGAIN_AFTER[run.attempts];
  const after = { ...run, attempts: run.attempts + 1 };
  if (wait === undefined) {
    const end = stuck(after, reason, `Stuck after ${after.attempts} tries`);
    return { run: end.run, events: [event("failed", FAILED, reason), ...end.events] };
  }
  const minutes = wait / MINUTE;
  const again = `${FAILED}. It is tried again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  return {
    run: { ...after, resume_at: now + wait, reason: null },
    events: [event("failed", again, reason)],
  };
}

const FAILED = "This stage could not finish";

const DONE: Readonly<Record<Stage, string>> = {
  build: "Built",
  review: "The review passed",
  fix: "Fixed",
  publish: "Sent to GitHub",
  checks: "The checks passed",
  merge: "Merged",
};

const RESUMED: Readonly<Record<Why, string>> = {
  answer: "You answered, so the work goes on",
  usage_reset: "The Claude plan can be used again",
  retry: "You asked for another try",
};

function findingsText(stage: Stage, count: number): string {
  if (stage === "publish") return "The changes conflict with the project's newest version";
  if (stage === "review")
    return `The review found ${count === 1 ? "a problem" : `${count} problems`}`;
  return "A check failed";
}

const dismissals = ({ dismissed = [] }: { dismissed?: readonly Dismissal[] }): NewEvent[] =>
  dismissed.map(({ finding, reason }) => event("dismissed", finding, reason));

function event(kind: EventKind, text: string, detail: string | null = null): NewEvent {
  return { kind, text, detail };
}
