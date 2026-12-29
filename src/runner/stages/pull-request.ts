// What the stages from `publish` on have in common, and what a Stop does with a pull request.
import type { Run } from "../../core/runs.ts";
import type { Left } from "../loop/engine.ts";
import type { Outcome } from "../loop/machine.ts";
import { closePr, findOwnPr, type OwnPr, PROGRAMS, type Programs } from "../merge/github.ts";
import { withFreshCheckout } from "../projects/checkout.ts";
import { readFeature } from "../projects/features.ts";
import type { Project } from "../projects/project.ts";
import { branchOf, projectOf } from "../workspace/folders.ts";

/** What these stages work with. No agent takes part in them. */
export type Publishing = {
  /** The data folder. */
  dir: string;
  programs?: Programs;
  /** How long to wait between two questions to GitHub, in milliseconds. */
  pause?: number;
};

export function given({ dir, programs = PROGRAMS, pause = 10_000 }: Publishing, run: Run) {
  return { dir, programs, pause, project: projectOf(dir, run) };
}

export const stuck = (reason: string): Outcome => ({ kind: "stuck", reason });

export const somebodyPushed = (run: Run) =>
  `someone else pushed to ${branchOf(run)} on GitHub, so what is there is not what was reviewed`;

export const wasClosed = (number: number) =>
  `the pull request #${number} was closed on GitHub. Open it again there and try again, or stop this run`;

/** Why there is nothing to merge, though the run had a pull request. */
export const isGone = (project: Project, run: Run) =>
  `GitHub shows no pull request of Dawnshift from ${branchOf(run)} into ${project.defaultBranch}. If #${run.pr_number} goes into another branch now, change that back and try again, or stop this run and close it there`;

export type FeatureChange = {
  /** Why the run may not go on. */
  reason: string;
  /** Whether the file is as the run's own merge leaves it, which GitHub may not show yet. */
  isAsMerged: boolean;
};

/**
 * How the feature's file on the default branch is not the run's copy of it any more. Belongs in
 * `withFreshCheckout`.
 */
export async function featureChange(
  project: Project,
  run: Run,
): Promise<FeatureChange | undefined> {
  const { path, body } = await readFeature(project, run.feature_id);
  if (body === run.feature_body) return undefined;
  const now = `${path} on ${project.defaultBranch} ${body === undefined ? "is gone" : "is another text now"}`;
  return {
    reason: `the feature changed after this run started: ${now}. Stop this run, and a new Start will use the new text`,
    isAsMerged: differenceOf(run.feature_body, body) === undefined,
  };
}

/**
 * The end of a run whose pull request has merged. What is not as it should be on the default branch
 * is the reason, and does not keep the run open: it has merged all the same. `pr` is what GitHub
 * says about the pull request.
 */
export async function hasMerged(
  project: Project,
  run: Run,
  pr: OwnPr | undefined,
): Promise<Left & { kind: "merged" }> {
  const wrong = await withFreshCheckout(project, async () => {
    try {
      const { path, body } = await readFeature(project, run.feature_id);
      const difference = differenceOf(run.feature_body, body);
      return difference && `${path} is not as the run should have left it: ${difference}`;
    } catch (error) {
      return `the feature's file could not be read after the merge: ${(error as Error).message}`;
    }
  });
  const other = pr !== undefined && pr.head !== run.head_sha;
  const reasons = [...(other ? [somebodyPushed(run)] : []), ...(wrong ? [wrong] : [])];
  return { kind: "merged", ...(reasons.length > 0 && { reason: reasons.join("\n") }) };
}

/** How the file differs from the run's copy with its status set to `done`. */
function differenceOf(before: string, after: string | undefined): string | undefined {
  if (after === undefined) return "it is not there";
  const [old, now] = [before.split("\n"), after.split("\n")];
  // The first one is the one in the header.
  const status = old.findIndex((line) => line.startsWith("status:"));
  for (let i = 0; i < Math.max(old.length, now.length); i++) {
    const [was, is] = [old[i], now[i]];
    const right = i === status ? /^status:[ \t]*done[ \t\r]*$/.test(is ?? "") : is === was;
    if (right) continue;
    const should = i === status ? "status: done" : was;
    return `line ${i + 1} is ${quoted(is)} and not ${quoted(should)}`;
  }
  return undefined;
}

const quoted = (line: string | undefined) => (line === undefined ? "missing" : `"${line}"`);

/** Closes the pull request of a run that was stopped, unless it has merged. Its branch stays. */
export const closeRun =
  (parts: Publishing) =>
  async (run: Run): Promise<Left> => {
    const { project, programs } = given(parts, run);
    const pr = await findOwnPr(project, programs, run);
    if (!pr) return { kind: "closed", number: null };
    // Also when it is closed already: the try before this one may not have got to the comment.
    const merged = pr.state === "merged" || (await closePr(project, programs, pr.number));
    return merged ? hasMerged(project, run, pr) : { kind: "closed", number: pr.number };
  };
