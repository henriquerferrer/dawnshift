import { setTimeout as sleep } from "node:timers/promises";
import type { Run } from "../../core/runs.ts";
import type { StageRunner } from "../loop/engine.ts";
import type { Outcome } from "../loop/machine.ts";
import {
  closePr,
  findOthersPrs,
  findOwnPr,
  type OwnPr,
  openPr,
  pushedAt,
} from "../merge/github.ts";
import { findLogin, headOnGitHub, push } from "../merge/push.ts";
import { git, runIn, withFreshCheckout } from "../projects/checkout.ts";
import type { Project } from "../projects/project.ts";
import { commitOf, lastMet } from "../workspace/commits.ts";
import { branchOf } from "../workspace/folders.ts";
import { mergeTrees, wasReviewed } from "./base.ts";
import { mixedUp, ownerOnly, readDiff } from "./owner-only.ts";
import {
  featureChange,
  given,
  type Publishing,
  somebodyPushed,
  stuck,
  wasClosed,
} from "./pull-request.ts";

/** How often GitHub is asked for the time of a push. */
const LOOKS = 10;

/**
 * Sends the reviewed commit to GitHub, with the default branch merged in, and opens the pull request.
 * Each step looks at what is there first, so the stage can begin again after any of them.
 */
export const publishStage =
  (parts: Publishing): StageRunner =>
  async (run, ctx) => {
    const { dir, project, programs, pause } = given(parts, run);
    const branch = branchOf(run);
    const sent = await withFreshCheckout(project, async (): Promise<Outcome | Sent> => {
      // The file first. If the pull request merges after that, it is known to have merged.
      const changed = await featureChange(project, run);
      const pr = await findOwnPr(project, programs, run);
      // The next stage tells how.
      if (pr?.state === "merged") return { kind: "done" };
      // It may have merged without showing that yet. The next stage waits for it.
      if (changed?.isAsMerged && pr?.state === "open") return { kind: "done" };
      if (changed) return stuck(changed.reason);
      if (pr?.state === "closed") return stuck(wasClosed(pr.number));
      if (!pr) {
        const others = await findOthersPrs(project, programs, run);
        const other = others.find(({ isInTheWay }) => isInTheWay);
        if (other) return stuck(isTaken(project, branch, other.number));
      }

      const now = await commitOf(project, branch);
      const there = await headOnGitHub(project, programs, run);
      // A runner that was killed right after a push could not save what it had sent.
      if (there !== run.head_sha && there !== now) return stuck(somebodyPushed(run));
      if (!(await wasReviewed(project, run, now))) {
        return stuck(`no review approved the commit ${now} that ${branch} is at`);
      }

      const merged = await withDefaultBranch(project, branch, now);
      if ("conflicts" in merged) {
        const files = merged.conflicts.join("\n");
        const finding = `${branch} conflicts with ${project.defaultBranch} in these files:\n${files}`;
        return { kind: "findings", findings: [finding] };
      }
      const { commit } = merged;
      const wrong = await problemWith(project, run, commit);
      if (wrong) return stuck(wrong);
      const login = await findLogin(dir, project, programs, commit, there);
      if (login) return stuck(`the new commits hold the login for ${login}, so nothing was sent`);

      ctx.signal.throwIfAborted();
      if (there !== commit) await push(project, programs, run, commit);
      const isNew = commit !== run.head_sha;
      if (isNew) ctx.save({ branch, head_sha: commit, pushed_at: null });
      return { kind: "sent", pr, commit, isTimed: !isNew && run.pushed_at !== null };
    });
    if (sent.kind !== "sent") return sent;

    ctx.signal.throwIfAborted();
    const number = sent.pr?.number ?? (await openPr(project, programs, run));
    // Stopped in the meantime. Nothing can be saved then, so it is closed here.
    if (ctx.signal.aborted) await closePr(project, programs, number);
    ctx.save({ pr_number: number });

    for (let looks = 0; !sent.isTimed; looks++) {
      const time = await pushedAt(project, programs, branch, sent.commit);
      if (time !== undefined) {
        ctx.save({ pushed_at: time });
        break;
      }
      if (looks === LOOKS) throw new Error(`GitHub does not say when ${branch} was pushed`);
      await sleep(pause, undefined, { signal: ctx.signal });
    }
    return { kind: "done" };
  };

/** Whoever opened a pull request can change its text and where it goes, so it is not adopted. */
const isTaken = ({ defaultBranch }: Project, branch: string, number: number) =>
  `someone else opened the pull request #${number} from ${branch} into ${defaultBranch}, and GitHub allows no second one. Close it there and try again, or stop this run`;

type Sent = {
  kind: "sent";
  pr: OwnPr | undefined;
  commit: string;
  /** Whether the time of its push is saved. */
  isTimed: boolean;
};

const WHO = { NAME: "Dawnshift", EMAIL: "dawnshift@localhost" };
const IDENTITY = Object.fromEntries(
  ["AUTHOR", "COMMITTER"].flatMap((role) =>
    Object.entries(WHO).map(([key, value]) => [`GIT_${role}_${key}`, value]),
  ),
);

/**
 * Merges the default branch into the run's, without a working folder: what a run wrote is not checked
 * out outside a container. Returns the commit the branch is at then, or the files that conflict.
 */
async function withDefaultBranch(
  project: Project,
  branch: string,
  commit: string,
): Promise<{ commit: string } | { conflicts: string[] }> {
  const { defaultBranch } = project;
  const main = (await git(project, "rev-parse", `refs/remotes/origin/${defaultBranch}`)).trim();
  if ((await lastMet(project, commit)).includes(main)) return { commit };
  const merged = await mergeTrees(project, commit, main);
  if ("conflicts" in merged) return merged;
  const message = `Merge ${defaultBranch} into ${branch}`;
  const args = ["commit-tree", merged.tree, "-p", commit, "-p", main, "-m", message];
  const { status, stdout, stderr } = await runIn(project, "git", args, IDENTITY);
  if (status !== 0) throw new Error(`git commit-tree: ${stderr.trim() || status}`);
  const made = stdout.trim();
  await git(project, "update-ref", `refs/heads/${branch}`, made, commit);
  return { commit: made };
}

/**
 * What the run changes that it may not, held against the default branch as it is now. The owner may
 * have added a link or a file since the work was looked at.
 */
async function problemWith(
  project: Project,
  run: Run,
  commit: string,
): Promise<string | undefined> {
  const from = `refs/remotes/origin/${project.defaultBranch}`;
  const diff = await readDiff(project, run.feature_id, from, commit);
  const refused = ownerOnly(diff);
  if (refused.length > 0) {
    return `the work changes what only the owner may change: ${refused.join(", ")}`;
  }
  const mixUps = mixedUp(diff).map(({ path, other }) => `${path} with ${other}`);
  if (mixUps.length > 0) return `a Mac would mix up files of the work: ${mixUps.join(", ")}`;
  return undefined;
}
