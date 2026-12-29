import type { StageRunner } from "../loop/engine.ts";
import { FixResult, renderPrompt } from "./render.ts";
import { findingsIn } from "./review.ts";
import { type Commits, NO_COMMIT, type Parts, work } from "./work.ts";

/** A new agent, and not the builder, puts right what the stage before this one has found. */
export const fixStage =
  (parts: Parts): StageRunner =>
  async (run, ctx) => {
    const found = ctx.events().findLast(({ kind }) => kind === "findings");
    if (!found?.detail) throw new Error("the run's events do not say what there is to fix");
    const findings = found.stage === "review" ? findingsIn(found.detail) : [found.detail];
    const checkFailed = found.stage === "checks" || found.stage === "merge";
    const { feature_body: feature } = run;
    return work(parts, run, ctx, {
      role: "fixer",
      begins: "A fixer starts on what was found",
      brief: (claudeMd) =>
        renderPrompt("fixer", { feature, claudeMd, findings, answers: ctx.answers() }),
      schema: FixResult,
      problems: (result, commits) => problemsWith(result, commits, checkFailed),
      report: ({ summary }) => summary,
      outcome: ({ dismissed, nothing_to_fix: reason }) =>
        reason === null
          ? { kind: "done", dismissed }
          : { kind: "nothing_to_fix", reason, dismissed },
    });
  };

function problemsWith(
  { dismissed, nothing_to_fix: nothing }: FixResult,
  { isNew, hasMoved }: Commits,
  checkFailed: boolean,
): string[] {
  if (nothing !== null && !checkFailed) {
    return [`There can be nothing to fix only after a failed check. The fixer said: ${nothing}`];
  }
  if (nothing !== null) {
    // No review would see that commit, because the check just runs again.
    return hasMoved ? ["The fixer found nothing to fix, and yet there is a new commit."] : [];
  }
  if (isNew) return [];
  // The owner has to decide then, and so has to see why.
  const left = dismissed.map(({ finding, reason }) => `Left as it was: ${finding}\nWhy: ${reason}`);
  return [[NO_COMMIT, ...left].join("\n")];
}
