// The one place that sends commits to GitHub.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Run } from "../../core/runs.ts";
import { Stuck } from "../loop/machine.ts";
import { findIn, git, runIn } from "../projects/checkout.ts";
import type { Project } from "../projects/project.ts";
import { branchOf } from "../workspace/folders.ts";
import { logIn, type Programs } from "./github.ts";

/**
 * Has git use the owner's login for GitHub, and for no other place. Git asks a small shell function
 * for it, which reads it from the environment, so that no command line shows it.
 */
export const WITH_LOGIN = [
  "credential.helper=",
  "credential.https://github.com.helper=!f() { printf 'username=x-access-token\\npassword=%s\\n' \"$GH_TOKEN\"; }; f",
  // The login is not one for SSH.
  "url.https://github.com/.insteadOf=git@github.com:",
  "url.https://github.com/.insteadOf=ssh://git@github.com/",
].flatMap((setting) => ["-c", setting]);

async function gitWithLogin(
  project: Project,
  programs: Programs,
  ...args: string[]
): Promise<string> {
  const login = await logIn(project, programs);
  const { status, stdout, stderr } = await runIn(project, "git", [...WITH_LOGIN, ...args], login);
  if (status !== 0) throw new Error(`git ${args[0]}: ${stderr.trim() || status}`);
  return stdout;
}

/** The commit that the run's branch is at on GitHub, or null without one. Belongs in a turn. */
export async function headOnGitHub(
  project: Project,
  programs: Programs,
  run: Run,
): Promise<string | null> {
  const ref = `refs/heads/${branchOf(run)}`;
  const found = await gitWithLogin(project, programs, "ls-remote", project.repo, ref);
  // Git also names a branch that only ends that way.
  const line = found.split("\n").find((line) => line.endsWith(`\t${ref}`));
  return line?.split("\t")[0] ?? null;
}

/**
 * Sends a commit to the run's branch on GitHub, and to nothing else. Throws `Stuck` when that is the
 * default branch, or when the branch there would lose a commit. Belongs in a turn.
 */
export async function push(
  project: Project,
  programs: Programs,
  run: Run,
  commit: string,
): Promise<void> {
  const branch = branchOf(run);
  if (branch === project.defaultBranch) {
    throw new Stuck(`${branch} is the project's default branch, and nothing is pushed to that`);
  }
  const there = await headOnGitHub(project, programs, run);
  if (there !== null) {
    // It fails as well when the commit there is not known here.
    const contains = ["merge-base", "--is-ancestor", there, commit];
    if ((await runIn(project, "git", contains)).status !== 0) {
      throw new Stuck(`${branch} on GitHub has a commit that a push would take away`);
    }
  }
  // Without a plus sign or `--force`, git and GitHub refuse to take commits away too.
  const ref = `${commit}:refs/heads/${branch}`;
  const how = ["--quiet", "--no-follow-tags", "--recurse-submodules=no"];
  await gitWithLogin(project, programs, "push", ...how, project.repo, ref);
}

/**
 * Which login the new commits hold: `GitHub` or `Claude`, or undefined when none. New is what is in
 * neither the default branch nor in `sent`. What a later commit removes counts too. This is a second
 * net, because no agent has a login. Belongs in a turn.
 */
export async function findLogin(
  dir: string,
  project: Project,
  programs: Programs,
  commit: string,
  sent: string | null,
): Promise<string | undefined> {
  const { GH_TOKEN = "" } = await logIn(project, programs);
  const path = join(dir, "claude-token");
  const logins = new Map([
    [GH_TOKEN, "GitHub"],
    [existsSync(path) ? readFileSync(path, "utf8").trim() : "", "Claude"],
  ]);
  // Each text holds an empty one.
  logins.delete("");
  const known = [`refs/remotes/origin/${project.defaultBranch}`, ...(sent ? [sent] : [])];
  const range = ["rev-list", "--objects", "--no-object-names", commit, "--not", ...known];
  const found = await findIn(project, await git(project, ...range), [...logins.keys()]);
  return found && logins.get(found);
}
