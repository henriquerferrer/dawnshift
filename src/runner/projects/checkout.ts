// The one place that runs programs in Dawnshift's own clone of a project.
import { execFile, spawn } from "node:child_process";
import { existsSync, globSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { clock } from "../../core/clock.ts";
import type { Project } from "./project.ts";

/** How long one command may take, in milliseconds. */
export const TIME_LIMIT = 5 * 60_000;

/** Where the merge driver (F1.21) keeps its notes, in the clone. */
export const DRIVER_NOTES = ".claude/sweap-merge";
/** How long the driver counts as alive after its last sign of life, in seconds. As in the driver. */
const DRIVER_SILENCE = 130;

/**
 * Where the programs are that work in the clone: git, `gh` and those of the merge driver. The services
 * have the same `PATH`, which is not that of a terminal.
 */
export const PROGRAM_PATH = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin";

/** Settings that hold for every git in the clone, whatever its own settings say. */
const SETTINGS = {
  "core.symlinks": "false",
  "core.hooksPath": "/dev/null",
  "core.fsmonitor": "false",
  // Tidying up in the background would outlast the turn.
  "gc.autoDetach": "false",
  "maintenance.autoDetach": "false",
};

/**
 * What a program in the clone gets to know. The runner's own environment holds logins, and
 * without HOME and the two files git finds no settings outside the clone.
 */
export function environment({ checkout }: Project): Record<string, string> {
  const settings = Object.entries(SETTINGS).flatMap(([key, value], index) => [
    [`GIT_CONFIG_KEY_${index}`, key],
    [`GIT_CONFIG_VALUE_${index}`, value],
  ]);
  return {
    PATH: PROGRAM_PATH,
    LC_ALL: "C",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_ATTR_NOSYSTEM: "1",
    GIT_CONFIG_COUNT: String(settings.length / 2),
    ...Object.fromEntries(settings),
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_TERMINAL_PROMPT: "0",
    // With a damaged clone, git would otherwise look for a repository in the folders around it.
    GIT_CEILING_DIRECTORIES: dirname(checkout),
  };
}

type Ended = { status: number; stdout: string; stderr: string };

/**
 * Runs a program in the clone. Rejects when it cannot start or does not end by itself, and at once
 * when `signal` is aborted, which also ends the program.
 */
export function runIn(
  project: Project,
  program: string,
  args: string[],
  extra: Record<string, string> = {},
  input?: string,
  signal?: AbortSignal,
): Promise<Ended> {
  return new Promise((done, fail) => {
    const options = {
      cwd: project.checkout,
      env: { ...environment(project), ...extra },
      timeout: TIME_LIMIT,
      maxBuffer: 64 * 1024 * 1024,
      ...(signal && { signal }),
    };
    const child = execFile(program, args, options, (error, stdout, stderr) => {
      if (!error) done({ status: 0, stdout, stderr });
      else if (typeof error.code === "number") done({ status: error.code, stdout, stderr });
      else if (error.killed) fail(new Error(`${program} took too long`, { cause: error }));
      else fail(error);
    });
    // A program that ends before it has read this says why in another way.
    if (input !== undefined) child.stdin?.on("error", () => {}).end(input);
  });
}

/** Runs git in the clone and returns what it prints. Belongs in a turn. */
export async function git(project: Project, ...args: string[]): Promise<string> {
  const { status, stdout, stderr } = await runIn(project, "git", args);
  if (status === 0) return stdout;
  // A time in the message would make each failure look like a new one.
  const message = stderr.trim().replace(/ after \d+ ms/g, "");
  throw new Error(`git ${args[0]}: ${message || `ended with ${status}`}`);
}

/**
 * Which of the texts is in one of the objects of the clone, named by their hashes: what files hold,
 * the names in folders, and commits with their messages. Undefined when none is. The objects can
 * be larger than what fits in memory. Belongs in a turn.
 */
export function findIn(
  project: Project,
  objects: string,
  texts: readonly string[],
): Promise<string | undefined> {
  return new Promise((done, fail) => {
    const child = spawn("git", ["cat-file", "--batch"], {
      cwd: project.checkout,
      env: environment(project),
      timeout: TIME_LIMIT,
    });
    // A text can begin in one part of the output and end in the next.
    const overlap = Math.max(...texts.map((text) => Buffer.byteLength(text))) - 1;
    let rest = Buffer.alloc(0);
    let found: string | undefined;
    let said = "";
    child.stdout.on("data", (part: Buffer) => {
      const bytes = Buffer.concat([rest, part]);
      found ??= texts.find((text) => bytes.includes(text));
      rest = bytes.subarray(Math.max(0, bytes.length - overlap));
    });
    child.stderr.setEncoding("utf8").on("data", (text: string) => {
      said = (said + text).slice(-2000);
    });
    child.on("error", fail);
    child.on("close", (status) => {
      if (status === 0) done(found);
      else fail(new Error(`git cat-file: ${said.trim() || `ended with ${status}`}`));
    });
    child.stdin.on("error", () => {}).end(objects);
  });
}

/**
 * What a file holds in the commit that is checked out. In the folder, a link is a file with only the
 * link's target. Here it is followed, as long as it stays in the project. An empty text when there is
 * no such file, and null when the name leads to something else. Belongs in `withFreshCheckout`.
 */
export async function readFollowed(project: Project, file: string): Promise<string | null> {
  const args = ["cat-file", "--batch", "--follow-symlinks"];
  const { status, stdout, stderr } = await runIn(project, "git", args, {}, `HEAD:${file}\n`);
  if (status !== 0) throw new Error(`git cat-file: ${stderr.trim() || `ended with ${status}`}`);
  if (stdout === `HEAD:${file} missing\n`) return "";
  const [, text = null] = /^[0-9a-f]+ blob \d+\n(.*)\n$/s.exec(stdout) ?? [];
  return text;
}

let lastTurn: Promise<unknown> = Promise.resolve();

/**
 * Runs `fn` when nobody else uses a clone. Whatever runs git in one waits here. A turn inside
 * another would wait for itself.
 */
export function inTurn<T>(fn: () => T | Promise<T>): Promise<T> {
  const turn = lastTurn.then(fn);
  lastTurn = turn.catch(() => {});
  return turn;
}

/**
 * Runs `fn` while the clone's folder holds exactly the project's default branch as it is now. The
 * runs' branches and the merge driver's notes stay as they are.
 */
export function withFreshCheckout<T>(project: Project, fn: () => T | Promise<T>): Promise<T> {
  return inTurn(async () => {
    await dropProjectNotes(project);
    await untilNoDriver(project);
    // Such a driver may have brought in more, with what it merged.
    await dropProjectNotes(project);
    await freshen(project);
    return fn();
  });
}

/**
 * Whether the project has files where the merge driver keeps its notes. The driver would believe
 * them, so it must not run then. Belongs in `withFreshCheckout`.
 */
export async function hasNotes(project: Project): Promise<boolean> {
  return (await notesIn(project, "HEAD")).length > 0;
}

/** What the commit has in the folder of the driver's notes: the paths of the entries there. */
async function notesIn(project: Project, commit: string): Promise<string[]> {
  const files = await git(project, "ls-tree", "-r", "-z", "--name-only", commit);
  const notes = asOnDisk(DRIVER_NOTES);
  return files
    .split("\0")
    .filter((file) => `${asOnDisk(file)}/`.startsWith(`${notes}/`))
    .map((file) => file.split("/").slice(0, 3).join("/"));
}

/** The same text for names that are one file on a Mac's disk, such as with an old long s. */
export function asOnDisk(name: string): string {
  const visible = name.normalize("NFC").replace(/\p{Default_Ignorable_Code_Point}/gu, "");
  // A capital sharp s becomes two letters only by way of the small one, and some letters with an
  // accent come apart on the way.
  return visible.toLowerCase().toUpperCase().toLowerCase().normalize("NFC");
}

/**
 * Removes the files that the project brought into the folder of the driver's notes. A checkout
 * does not do that once the project has removed them, because it leaves that folder alone.
 */
async function dropProjectNotes(project: Project): Promise<void> {
  const { checkout, defaultBranch } = project;
  if (!existsSync(join(checkout, ".git"))) return;
  // The second is ahead when a checkout, or the driver after a merge, was cut short.
  for (const commit of ["HEAD", `refs/remotes/origin/${defaultBranch}`]) {
    const { status } = await runIn(project, "git", ["rev-parse", "--verify", "--quiet", commit]);
    if (status !== 0) continue;
    for (const note of await notesIn(project, commit)) {
      rmSync(join(checkout, note), { recursive: true, force: true });
    }
  }
}

/**
 * Waits for a merge driver that outlived the last runner. Its merge check still reads the folder,
 * and could miss what it looks for while the files are written anew. It gets no more time than a
 * driver whose runner lives. Then removes what a killed driver left half saved.
 */
async function untilNoDriver({ checkout }: Project): Promise<void> {
  const end = clock.now() + TIME_LIMIT;
  for (const lease of globSync(`${DRIVER_NOTES}/*.lock/info`, { cwd: checkout })) {
    while (isHeld(join(checkout, lease)) && clock.now() < end) await sleep(100);
  }
  // Notes that a driver was killed over before they were in place. The next one would stop at them.
  for (const notes of globSync(`${DRIVER_NOTES}/*.json.v*`, { cwd: checkout })) {
    rmSync(join(checkout, notes), { recursive: true, force: true });
  }
}

function isHeld(lease: string): boolean {
  try {
    const info = readFileSync(lease, "utf8");
    const read = (key: string) => Number(new RegExp(`^${key}=(\\d+)$`, "m").exec(info)?.[1]);
    const pid = read("pid");
    // To the system, 0 is not a process but the runner's own group.
    if (!(pid > 0)) return false;
    process.kill(pid, 0);
    const silence = clock.now() / 1000 - read("heartbeat");
    return silence >= 0 && silence <= DRIVER_SILENCE;
  } catch {
    // The driver has let go, or is gone.
    return false;
  }
}

/**
 * Whether the clone is there with the project in it. A first download that failed leaves one that is
 * empty. This only reads, so it needs no turn.
 */
export async function isCloned(project: Project): Promise<boolean> {
  if (!existsSync(join(project.checkout, ".git"))) return false;
  const commit = ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"];
  return (await runIn(project, "git", commit)).status === 0;
}

async function freshen(project: Project): Promise<void> {
  const { checkout, repo, defaultBranch } = project;
  const own = join(checkout, ".git");
  mkdirSync(checkout, { recursive: true });
  if (!existsSync(own) && readdirSync(checkout).length > 0) {
    throw new Error(`${checkout} is not a clone, and it is not empty`);
  }
  // Left by a git that was killed. No branch can have a name that ends this way.
  for (const lock of globSync(["*.lock", "refs/**/*.lock"], { cwd: own })) rmSync(join(own, lock));

  // Harmless when done already, so a first time that was cut short needs no care.
  await git(project, "init", "--quiet", "--template=");
  await git(project, "config", "remote.origin.url", repo);
  // The merge driver and its git get none of the environment, so the clone has to say it too.
  for (const [key, value] of Object.entries(SETTINGS)) {
    await git(project, "config", "--replace-all", key, value);
  }
  const remote = `refs/remotes/origin/${defaultBranch}`;
  await git(
    project,
    "fetch",
    "--quiet",
    "--no-tags",
    // To look for submodules, git would read the index, and a damaged one would stop it.
    "--no-recurse-submodules",
    "origin",
    `+refs/heads/${defaultBranch}:${remote}`,
  );

  // Without its index git takes no file for unchanged: it removes the files and writes them anew.
  // Not before the fetch, which can fail: the clone would be left as if each file were deleted.
  rmSync(join(own, "index"), { force: true });
  await git(project, "clean", "--quiet", "-ffdx", `--exclude=/${DRIVER_NOTES}/`);
  await git(project, "checkout", "--quiet", "--force", "-B", defaultBranch, remote);
}
