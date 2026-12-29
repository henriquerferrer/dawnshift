// The default branch, merged into a run's branch without a working folder. Belongs in a turn.
import type { Run } from "../../core/runs.ts";
import { git, runIn } from "../projects/checkout.ts";
import type { Project } from "../projects/project.ts";

/** What two commits are together, or the files in which they conflict. */
export async function mergeTrees(
  project: Project,
  ours: string,
  theirs: string,
): Promise<{ tree: string } | { conflicts: string[] }> {
  const how = ["--write-tree", "-z", "--name-only", "--no-messages"];
  // What `.gitattributes` says about merging is taken from the owner's side, and not from the folder,
  // so that merging the same two commits again gives the same.
  const args = [`--attr-source=${theirs}`, "merge-tree", ...how, ours, theirs];
  const { status, stdout, stderr } = await runIn(project, "git", args);
  const [tree = "", ...conflicts] = stdout.split("\0").filter(Boolean);
  if (status === 0) return { tree };
  if (status === 1) return { conflicts };
  throw new Error(`git merge-tree: ${stderr.trim() || status}`);
}

/**
 * Whether a review approved the commit, or one that leads to it only by merges of the default
 * branch without a conflict and without any other change.
 */
export async function wasReviewed(project: Project, run: Run, commit: string): Promise<boolean> {
  const main = `refs/remotes/origin/${project.defaultBranch}`;
  for (let at = commit; run.reviewed_sha !== null && at !== ""; ) {
    if (at === run.reviewed_sha) return true;
    const shown = await git(project, "rev-list", "--parents", "--max-count=1", at);
    const [, ours, theirs, ...more] = shown.trim().split(" ");
    if (!ours || !theirs || more.length > 0) return false;
    const isOwners = ["merge-base", "--is-ancestor", theirs, main];
    if ((await runIn(project, "git", isOwners)).status !== 0) return false;
    // Merged again, because the commit could hold anything.
    const merged = await mergeTrees(project, ours, theirs);
    const tree = (await git(project, "rev-parse", `${at}^{tree}`)).trim();
    if (!("tree" in merged) || merged.tree !== tree) return false;
    at = ours;
  }
  return false;
}
