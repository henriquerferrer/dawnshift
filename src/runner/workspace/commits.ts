// How commits cross between Dawnshift's own checkout and the copies that agents work in: as bundle
// files, and only that way. What comes out of a container is not trusted.
import type { ChildProcess } from "node:child_process";
import { constants, createWriteStream, mkdirSync, renameSync, rmSync } from "node:fs";
import { open, stat } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import type { Run } from "../../core/runs.ts";
import { git, inTurn, runIn, TIME_LIMIT, withFreshCheckout } from "../projects/checkout.ts";
import type { Project } from "../projects/project.ts";
import { branchOf, createWorkspace, projectOf, takingFolder } from "./folders.ts";

/** `args` start in `folder`, which is `build` or a `review-<n>`; `../in` and `../out` are beside it. */
export type Command = { folder: string; args: [string, ...string[]] };

/** Runs a command where it can reach no more than its agent, and returns its process. */
export type Inside = (run: Run, command: Command) => ChildProcess;

/** The largest bundle that is taken out, in bytes. It holds the project's whole history. */
export const SIZE_LIMIT = 512 * 1024 * 1024;

/**
 * Brings what was sent to the builder's `repo`, and its branch up to date when that loses nothing.
 * An agent may have left the clone in any state. When the state is in the way, the branch and the
 * files stay as they are, the agent starts there, and `takeOut` says what is wrong with the branch.
 */
const UPDATE = `
export GIT_NO_REPLACE_OBJECTS=1
# The hooks of the project do not run here, because they can fail or take long.
export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/dev/null
# Whether nothing is left to commit, and no merge or rebase waits to be finished.
settled() {
  for left in MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD rebase-merge rebase-apply; do
    if [ -e ".git/$left" ]; then return 1; fi
  done
  left=$(git status --porcelain --untracked-files=all --ignore-submodules=none) && [ -z "$left" ]
}
update() (
  set -e
  cd repo
  # The note that an agent may have worked here. It is not in .git, which an agent can make anew.
  begun=../begun
  if [ -z "$(ls -A)" ]; then rm -rf "$begun"; fi
  # Left by a git that was killed. No branch can have a name that ends this way.
  if [ -d .git ]; then find .git -name '*.lock' -type f -exec rm -f {} +; fi
  git init --quiet --template= --initial-branch="$1"
  # Old names under origin/ go first, because they can be in the way of those that were sent.
  git fetch --quiet --no-tags --no-recurse-submodules --prune ../../in/run.bundle \
    '+refs/heads/*:refs/remotes/origin/*'
  sent="refs/remotes/origin/$1"
  if ! git show-ref --quiet --verify "refs/heads/$1"; then
    # Without the note, this is a first checkout, or one that was cut short. With it, the agent has
    # renamed or removed its branch.
    if [ ! -e "$begun" ] && ! git rev-parse --quiet --verify HEAD >/dev/null; then
      git checkout --quiet --force --no-track -B "$1" "$sent"
    fi
  # A branch with other commits than those sent stays too: takeOut says that history was rewritten.
  elif ! git merge-base --is-ancestor "$sent" "refs/heads/$1" &&
    git merge-base --is-ancestor "refs/heads/$1" "$sent" && settled; then
    # Only a step forward here. Git still refuses it when it would lose a change that it was told to
    # overlook or a file that it ignores, or when the branch is checked out in another folder too.
    git checkout --quiet --no-overwrite-ignore --no-track -B "$1" "$sent" || echo "left as it is"
  fi
  if [ ! -e "$begun" ]; then : >"$begun"; fi
)
# Not as a condition, because "set -e" would do nothing in it then.
update "$1"
failed=$?
if [ "$failed" = 0 ]; then exit; fi
if [ ! -e begun ]; then exit "$failed"; fi
# Git may not be able to use what the agent left. That is so when a new repository, without the
# settings in the agent's home, takes the same bundle. Otherwise this computer is at fault.
apart=$(mktemp -d ./apart.XXXXXX) || exit "$failed"
export GIT_CONFIG_GLOBAL=/dev/null
git init --quiet --bare --template= "$apart" &&
  git -C "$apart" fetch --quiet --no-tags ../../in/run.bundle '+refs/heads/*:refs/heads/*' &&
  failed=0
rm -rf "$apart"
exit "$failed"`;

const CLONE = `
export GIT_NO_REPLACE_OBJECTS=1
exec git clone --quiet --branch "$1" ../in/run.bundle repo`;

/** Git's status when it cannot go on. The three scripts below end with it when the clone is at fault. */
const FATAL = 128;

const BUNDLE = `
set -e
export GIT_NO_REPLACE_OBJECTS=1
rm -rf ../out/run.bundle ../out/run.bundle.lock
cd repo || exit ${FATAL}
found=0
git show-ref --quiet --verify "refs/heads/$1" || found=$?
if [ "$found" = 1 ]; then echo missing; exit; fi
if [ "$found" != 0 ]; then exit "$found"; fi
if git bundle create --quiet ../../out/run.bundle "refs/heads/$1"; then exit; fi
# When it cannot be written to nowhere either, the clone is at fault, and not a disk that is full.
if git bundle create --quiet - "refs/heads/$1" >/dev/null 2>&1; then exit 1; fi
exit ${FATAL}`;

const STATUS = `
export GIT_NO_REPLACE_OBJECTS=1
cd repo || exit ${FATAL}
exec git status --porcelain --untracked-files=all --ignore-submodules=none`;

const CHECKED_OUT = `
cd repo || exit ${FATAL}
found=0
git symbolic-ref --quiet HEAD || found=$?
# That is git's way to say that HEAD is only a commit.
[ "$found" = 1 ] || exit "$found"`;

/** What the agent's side handed over cannot be taken. Its message says why. */
export class Refused extends Error {}

/**
 * Sends the run's branch and the default branch, as they are now, to `build` or to a new
 * `review-<n>`. A review also gets `in/review.diff`. Returns the commit that was sent.
 */
export async function sendIn(
  dir: string,
  run: Run,
  inside: Inside,
  folder = "build",
): Promise<string> {
  const project = projectOf(dir, run);
  const { defaultBranch } = project;
  const branch = branchOf(run);
  const target = join(createWorkspace(dir, run), "in");
  const sent = await withFreshCheckout(project, async () => {
    if (!(await commitOf(project, branch))) {
      await git(project, "branch", "--no-track", branch, defaultBranch);
    }
    const bundle = join(target, "run.bundle");
    const diff = join(target, "review.diff");
    // Left by a git that was killed. And git writes through a link that has the place of its file.
    for (const path of [bundle, `${bundle}.lock`, `${diff}.new`]) rmSync(path, { force: true });
    const refs = [branch, defaultBranch].map((name) => `refs/heads/${name}`);
    await git(project, "bundle", "create", "--quiet", bundle, ...refs);
    const commit = await commitOf(project, branch);
    if (folder !== "build") await writeDiff(project, commit, diff);
    return commit;
  });
  await runInside(inside, run, folder, folder === "build" ? UPDATE : CLONE);
  return sent;
}

/**
 * Where a commit last met the default branch, as that was last fetched. Mostly that is one commit.
 * Belongs in a turn.
 */
export async function lastMet(project: Project, commit: string): Promise<string[]> {
  const main = `refs/remotes/origin/${project.defaultBranch}`;
  const { stdout } = await runIn(project, "git", ["merge-base", "--all", main, commit]);
  return stdout.split("\n").filter(Boolean);
}

/** Writes each line that the commit changes since it last met the default branch. */
async function writeDiff(project: Project, commit: string, path: string): Promise<void> {
  const [met, ...others] = await lastMet(project, commit);
  if (!met || others.length > 0) {
    const places = met ? others.length + 1 : 0;
    throw new Error(
      `the run's branch and ${project.defaultBranch} last met in ${places} places, so no one diff shows all it changes`,
    );
  }
  // `diff-tree` ignores the settings for what people see, and shows a moved file in full. With
  // these options the project's own files cannot turn a change into a summary either.
  const whole = ["--text", "--no-ext-diff", "--no-textconv", "--ignore-submodules=none"];
  await git(project, "diff-tree", "-r", "-p", ...whole, `--output=${path}.new`, met, commit);
  renameSync(`${path}.new`, path);
}

/**
 * Takes the run's branch out of `build` and into Dawnshift's own checkout. Returns its commit. A
 * bundle that is refused changes nothing there.
 */
export async function takeOut(dir: string, run: Run, inside: Inside): Promise<string> {
  const project = projectOf(dir, run);
  const branch = branchOf(run);
  createWorkspace(dir, run);
  if ((await ask(inside, run, BUNDLE)).trim() === "missing") {
    throw new Refused(`git in the workspace: there is no branch ${branch}`);
  }
  return inTurn(async () => {
    // Looked at again, now that the agent's side had its turn.
    const out = join(createWorkspace(dir, run), "out/run.bundle");
    const folder = takingFolder(dir, run);
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    try {
      const copy = join(folder, "run.bundle");
      await copyOut(out, copy);
      const commit = await commitIn(copy, branch);
      await fetchBundle(project, copy, join(folder, "checked"), branch, commit);
      return commit;
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
}

/**
 * What is not committed in `build`: a line for each file, as git in the agent's container tells it.
 * With very many files, only the first of them.
 */
export async function uncommitted(run: Run, inside: Inside): Promise<string[]> {
  return (await ask(inside, run, STATUS)).split("\n").filter(Boolean);
}

/** The branch that is checked out in `build`, or an empty text when that is only a commit. */
export async function checkedOut(run: Run, inside: Inside): Promise<string> {
  return (await ask(inside, run, CHECKED_OUT)).trim().replace(/^refs\/heads\//, "");
}

/** Copies a file that an agent may have replaced by anything, and may still be changing. */
async function copyOut(from: string, to: string): Promise<void> {
  // Without O_NONBLOCK, opening a pipe would wait for someone to write to it.
  const how = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  const file = await open(from, how).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") throw refused("there is none");
    if (error.code === "ELOOP") throw refused("it is not a plain file");
    throw error;
  });
  try {
    const found = await file.stat();
    if (!found.isFile()) throw refused("it is not a plain file");
    if (found.size > SIZE_LIMIT) throw tooLarge();
    // One byte more than allowed, to notice a file that has grown since.
    const bytes = file.createReadStream({ start: 0, end: SIZE_LIMIT, autoClose: false });
    await pipeline(bytes, createWriteStream(to, { mode: 0o600 }));
    if ((await stat(to)).size > SIZE_LIMIT) throw tooLarge();
  } finally {
    await file.close();
  }
}

/**
 * The commit of the one branch in the bundle. Its header has to be exactly the one that git writes
 * for a branch with its whole history. Others can name more branches, or commits and files that
 * the bundle leaves out.
 */
async function commitIn(bundle: string, branch: string): Promise<string> {
  const before = "# v2 git bundle\n";
  const after = ` refs/heads/${branch}\n\n`;
  const file = await open(bundle);
  try {
    const { buffer, bytesRead } = await file.read({
      buffer: Buffer.alloc(before.length + 40 + after.length),
    });
    const header = buffer.toString("latin1", 0, bytesRead);
    const commit = header.slice(before.length, before.length + 40);
    if (/^[0-9a-f]{40}$/.test(commit) && header === before + commit + after) return commit;
    throw refused(`it does not hold exactly the branch ${branch} with its whole history`);
  } finally {
    await file.close();
  }
}

/** Moves the run's branch on to the commit in the bundle, after trying it in a repository apart. */
async function fetchBundle(
  project: Project,
  bundle: string,
  folder: string,
  branch: string,
  commit: string,
): Promise<void> {
  const before = await commitOf(project, branch);
  if (!before) throw new Error(`nothing was sent in for ${branch}`);
  const ref = `refs/heads/${branch}`;
  mkdirSync(folder);
  const apart = { ...project, checkout: folder };
  await git(apart, "init", "--quiet", "--bare", "--template=");
  await fetch(apart, bundle, ref).catch((error: Error) => {
    // An object that git does not accept. Anything else can be the fault of this computer.
    if (/fatal: fsck error/.test(error.message)) throw refused(error.message);
    throw error;
  });
  const contains = ["merge-base", "--is-ancestor", before, commit];
  // It fails as well when the old commit is not there at all.
  if ((await runIn(apart, "git", contains)).status !== 0) {
    throw refused(`history was rewritten: ${branch} does not contain ${before} any more`);
  }
  await fetch(project, folder, ref);
}

/** Fetches one branch from a bundle or a repository, and checks each object that comes with it. */
async function fetch(project: Project, from: string, ref: string): Promise<void> {
  const args = ["--quiet", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head"];
  const command = ["-c", "fetch.fsckObjects=true", "fetch", ...args, from, `${ref}:${ref}`];
  const { status, stderr } = await runIn(project, "git", command);
  if (status !== 0) throw new Error(`git fetch: ${stderr.trim()}`);
}

const refused = (reason: string) => new Refused(`the agent's bundle was refused: ${reason}`);
const tooLarge = () => refused(`it is larger than ${SIZE_LIMIT} bytes`);

/** The commit of a branch in Dawnshift's own checkout, or an empty text. Belongs in a turn. */
export async function commitOf(project: Project, branch: string): Promise<string> {
  const found = await git(
    project,
    "for-each-ref",
    "--format=%(objectname)",
    `refs/heads/${branch}`,
  );
  return found.trim();
}

/** Asks git about `build`. Refuses a clone that git cannot read, with what git says. */
function ask(inside: Inside, run: Run, script: string): Promise<string> {
  return runInside(inside, run, "build", script).catch((error: Error) => {
    throw error instanceof Failed && error.status === FATAL ? new Refused(error.message) : error;
  });
}

/** A script that ended by itself, but not well. */
class Failed extends Error {
  readonly status: number | null;

  constructor(message: string, status: number | null) {
    super(message);
    this.status = status;
  }
}

/** Runs one of the scripts above, and returns the start of what it prints. Rejects when it fails. */
function runInside(inside: Inside, run: Run, folder: string, script: string): Promise<string> {
  return new Promise((done, fail) => {
    const child = inside(run, { folder, args: ["sh", "-c", script, "sh", branchOf(run)] });
    // Nothing is said to it, and a program that listens would otherwise wait.
    child.stdin?.end();
    let out = "";
    let said = "";
    child.stdout?.setEncoding("utf8").on("data", (text: string) => {
      if (out.length < 10_000) out += text;
    });
    child.stderr?.setEncoding("utf8").on("data", (text: string) => {
      said = (said + text).slice(-2000);
    });
    const timer = setTimeout(() => {
      child.kill();
      fail(new Error("git in the workspace took too long"));
    }, TIME_LIMIT);
    child.on("error", (error) => {
      clearTimeout(timer);
      fail(error);
    });
    child.on("close", (status, signal) => {
      clearTimeout(timer);
      if (status === 0) return done(out);
      const reason = said.trim() || `ended with ${status ?? signal}`;
      fail(new Failed(`git in the workspace: ${reason}`, status));
    });
  });
}
