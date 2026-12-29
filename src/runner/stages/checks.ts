import { setTimeout as sleep } from "node:timers/promises";
import type { Run, RunEvent } from "../../core/runs.ts";
import type { Context, StageRunner } from "../loop/engine.ts";
import type { Outcome } from "../loop/machine.ts";
import { type Check, rerun, tick } from "../merge/driver.ts";
import { findOthersPrs, findOwnPr, logOf, type Programs, reviewsSince } from "../merge/github.ts";
import { headOnGitHub } from "../merge/push.ts";
import { withFreshCheckout } from "../projects/checkout.ts";
import type { Project } from "../projects/project.ts";
import {
  featureChange,
  given,
  hasMerged,
  isGone,
  type Publishing,
  somebodyPushed,
  stuck,
  wasClosed,
} from "./pull-request.ts";

/** Waits for GitHub's checks. The driver merges as soon as they have passed. */
export const checksStage =
  (parts: Publishing): StageRunner =>
  (run, ctx) =>
    untilDecided(parts, run, ctx);

const RUNS_AGAIN = "The failed check is run again";
const PASSED = "The check passed this time";
/** How often the pull request may be behind what the branches show. */
const LOOKS = 30;

/** Asks the merge driver until it says something that ends the stage. */
export async function untilDecided(parts: Publishing, run: Run, ctx: Context): Promise<Outcome> {
  const { dir, project, programs, pause } = given(parts, run);
  const nothing = nothingToFix(ctx.events());
  let isDue = nothing !== undefined && run.stage === "checks";
  const passed = () => {
    if (nothing && !nothing.hasPassed) ctx.note(PASSED);
  };
  for (let looks = 0; ; await sleep(pause, undefined, { signal: ctx.signal })) {
    // The file first. If the pull request merges after that, it is known to have merged.
    const [changed, there] = await withFreshCheckout(project, async () => [
      await featureChange(project, run),
      await headOnGitHub(project, programs, run),
    ]);
    const pr = await findOwnPr(project, programs, run);
    if (pr?.state === "merged") return hasMerged(project, run, pr);
    if (changed) {
      // The default branch can have the merge some seconds before the pull request shows it.
      if (changed.isAsMerged && pr?.state === "open" && ++looks <= LOOKS) continue;
      return stuck(changed.reason);
    }
    if (pr?.state === "closed") return stuck(wasClosed(pr.number));
    if (there !== run.head_sha) return stuck(somebodyPushed(run));
    if (!pr || pr.head !== there) {
      // GitHub shows a push on the pull request a moment later, and the driver goes by that.
      if (++looks <= LOOKS) continue;
      if (!pr) return stuck(isGone(project, run));
      throw new Error("GitHub does not show the pull request as it was sent");
    }
    looks = 0;

    if (nothing && isDue) {
      // Noted first. After a runner that was killed here, a refusal can mean that it did ask.
      if (!nothing.wasAsked) ctx.note(RUNS_AGAIN, nothing.reason);
      const answer = await rerun(dir, pr.number, nothing.reason, programs);
      if (answer.kind === "refused" && !nothing.wasAsked) {
        return stuck(`the failed check could not run again: ${answer.reason}`);
      }
      isDue = false;
      // The driver merges into the branch that the pull request names, so a tick comes right after a look.
      continue;
    }

    ctx.signal.throwIfAborted();
    // Told which commit it may merge, because someone can push after the look above.
    const answer = await tick(dir, pr.number, programs, ctx.signal, there);
    switch (answer.kind) {
      case "merged": {
        // Looked up again, because someone can have pushed just before the driver merged, or have made
        // the pull request go into another branch.
        const now = await findOwnPr(project, programs, run);
        if (!now) return stuck(isGone(project, run));
        passed();
        return hasMerged(project, run, now);
      }
      case "merging":
        if (run.stage === "merge") break;
        passed();
        return answer;
      case "code_failure": {
        const names = answer.checks.map(({ name }) => name).join(", ");
        if (nothing && !nothing.wasRetried) {
          return stuck(
            `${names} failed again. The fixer had found nothing to fix: ${nothing.reason}`,
          );
        }
        return explain(project, programs, run, pr.number, answer.checks);
      }
      case "again":
        break;
      default:
        return answer;
    }
  }
}

type Nothing = {
  /** Why the fixer found nothing to fix. */
  reason: string;
  /** Whether the driver was asked before to run the check again. */
  wasAsked: boolean;
  /** Whether it is noted already that the check passed after that. */
  hasPassed: boolean;
  /** Whether the owner asked for another try since. */
  wasRetried: boolean;
};

/** What the last fixer said, when it found nothing to fix and nothing was sent since. */
function nothingToFix(events: RunEvent[]): Nothing | undefined {
  const last = events.findLastIndex(({ kind }) =>
    ["findings", "nothing_to_fix", "behind"].includes(kind),
  );
  const said = events[last];
  if (said?.kind !== "nothing_to_fix") return undefined;
  const since = events.slice(last + 1);
  const isNoted = (note: string) =>
    since.some(({ kind, text }) => kind === "note" && text === note);
  return {
    reason: said.detail ?? "",
    wasAsked: isNoted(RUNS_AGAIN),
    hasPassed: isNoted(PASSED),
    wasRetried: since.some(({ kind }) => kind === "retry"),
  };
}

/** What a fixer is told about failed checks: the logs, and what the review bot wrote. */
async function explain(
  project: Project,
  programs: Programs,
  run: Run,
  pr: number,
  checks: Check[],
): Promise<Outcome> {
  const parts: string[] = [];
  // GitHub does not say for which of two pull requests from one branch a job ran.
  const isShared = (await findOthersPrs(project, programs, run)).length > 0;
  for (const { name, job } of checks) {
    const log = await logOf(project, programs, job);
    if (log === undefined) continue;
    const rest = isShared
      ? "Its log is left out, because it can hold the words of someone else who opened a pull request from this branch."
      : `Its log ends like this:\n${log}`;
    parts.push(`The check ${name} failed on GitHub. ${rest}`);
  }
  if (parts.length === 0) {
    const names = checks.map(({ name }) => name).join(", ");
    return stuck(`${names} failed for a copy of the project, and not for the run's pull request`);
  }
  // Without the time of the push, what was written before it could not be told apart.
  if (run.pushed_at !== null) {
    for (const said of await reviewsSince(project, programs, pr, run.pushed_at)) {
      parts.push(`The review on GitHub says:\n${said}`);
    }
  }
  return { kind: "findings", findings: [parts.join("\n\n")] };
}
