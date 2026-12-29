// Where each run works, and what goes when it ends. An agent can put anything in `build`, `out` and
// `review-<n>`, so nothing here opens a file or runs a program in them.
import { execFile } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import type { Db } from "../../core/db/open.ts";
import { type Run, readRun } from "../../core/runs.ts";
import { workDir } from "../../core/settings.ts";
import { git, inTurn } from "../projects/checkout.ts";
import { type Project, readProject, realPath } from "../projects/project.ts";

const start = promisify(execFile);

/** What tells whose folders they are. */
export type Owner = Pick<Run, "id" | "project_id" | "started_at">;

/** The run's branch, in Dawnshift's own checkout and in `repo`. */
export function branchOf({ id, feature_id }: Run): string {
  // Git refuses a dot in front and two in a row. The number keeps two runs apart.
  const name = feature_id.slice(0, 100).replace(/^\.|\.(?=\.)|[^A-Za-z0-9._-]/g, "-");
  return `dawnshift/${name}-run-${id}`;
}

/** The project of the run, which has to be the one in `projects.json`. */
export function projectOf(dir: string, run: Owner): Project {
  const project = readProject(dir);
  if (project.id === run.project_id) return project;
  throw new Error(`run ${run.id} is of the project ${run.project_id}, not of ${project.id}`);
}

/** Where the commits of a stopped run are kept: a bundle of its branch with the whole history. */
export function keptBundle(dir: string, run: Run): string {
  return join(dir, "bundles", `run-${run.id}.bundle`);
}

/** Where a bundle is looked at before its commits are taken. Of use only during that. */
export function takingFolder(dir: string, run: Run): string {
  return join(dir, "bundles", `run-${run.id}.taking`);
}

/** Creates what is missing of the run's folders, and returns the folder that holds them. */
export function createWorkspace(dir: string, run: Owner): string {
  const folder = join(projectFolder(dir, projectOf(dir, run)), `run-${run.id}`);
  mkdirSync(dirname(dirname(folder)), { recursive: true, mode: 0o700 });
  ensureFolder(dirname(folder));
  ensureFolder(folder);
  claim(folder, run);
  for (const name of ["in", "out"]) ensureFolder(join(folder, name));
  createThree(join(folder, "build"));
  return folder;
}

/** Creates new folders for one reviewer. Returns their name in the run's folder. */
export function createReview(dir: string, run: Owner): string {
  const folder = createWorkspace(dir, run);
  const numbers = readdirSync(folder).map((name) => Number(/^review-(\d+)$/.exec(name)?.[1] ?? 0));
  const name = `review-${Math.max(...numbers) + 1}`;
  createThree(join(folder, name));
  return name;
}

function createThree(folder: string): void {
  ensureFolder(folder);
  for (const name of ["repo", "home", "cache"]) ensureFolder(join(folder, name));
}

let lastRemoval: Promise<unknown> = Promise.resolve();

/**
 * Removes the folders and the local branch of a run that ended. The commits of a stopped run are
 * kept as a bundle in the data folder. One removal waits for the other, because two of the same
 * folder would fail on what is gone already.
 */
export function removeWorkspace(dir: string, run: Run): Promise<void> {
  const removal = lastRemoval.then(() => removeNow(dir, run));
  lastRemoval = removal.catch(() => {});
  return removal;
}

async function removeNow(dir: string, run: Run): Promise<void> {
  if (run.ended_at === null) throw new Error(`run ${run.id} is still open`);
  const project = projectOf(dir, run);
  const folder = join(projectFolder(dir, project), `run-${run.id}`);
  const there = isFolder(dirname(folder)) && isFolder(folder);
  if (there) claim(folder, run);
  await inTurn(() => removeBranch(dir, project, run));
  if (there) await removeFolder(folder);
}

/** Removes the folders of a check, which is no real run and has no branch. */
export async function removeTrial(dir: string, run: Owner): Promise<void> {
  const folder = join(projectFolder(dir, projectOf(dir, run)), `run-${run.id}`);
  if (!isFolder(dirname(folder)) || !isFolder(folder)) return;
  claim(folder, run);
  await removeFolder(folder);
}

async function removeFolder(folder: string): Promise<void> {
  // An agent may have closed some of its folders. Neither program follows the links it finds.
  await start("/bin/chmod", ["-R", "u+rwx", folder]).catch(() => {});
  // The note about its owner goes last, so that a removal that was cut short can be done again.
  const rest = readdirSync(folder).filter((name) => name !== OWNER);
  await start("/bin/rm", ["-rf", "--", ...rest.map((name) => join(folder, name))]);
  rmSync(folder, { recursive: true });
}

async function removeBranch(dir: string, project: Project, run: Run): Promise<void> {
  const kept = keptBundle(dir, run);
  const branch = branchOf(run);
  const ref = `refs/heads/${branch}`;
  if (existsSync(join(project.checkout, ".git")) && (await git(project, "for-each-ref", ref))) {
    const main = `refs/remotes/origin/${project.defaultBranch}`;
    const own = await git(project, "rev-list", "--max-count=1", ref, `^${main}`);
    if (own && run.status === "stopped") {
      mkdirSync(dirname(kept), { recursive: true, mode: 0o700 });
      // Left by a git that was killed.
      rmSync(`${kept}.lock`, { force: true });
      await git(project, "bundle", "create", "--quiet", kept, ref);
    }
    await git(project, "branch", "--quiet", "-D", branch);
  }
  rmSync(takingFolder(dir, run), { recursive: true, force: true });
  if (run.status === "merged") rmSync(kept, { force: true });
}

/** Removes what is left of runs that ended when the last runner could not do it any more. */
export async function removeEnded(db: Db, dir: string): Promise<void> {
  const folder = projectFolder(dir, readProject(dir));
  if (!isFolder(folder)) return;
  // All of them before the first wait: a run that ends later may still have a stage at work.
  const ended = readdirSync(folder)
    .map((name) => readRun(db, Number(/^run-(\d+)$/.exec(name)?.[1] ?? 0))?.run)
    .filter((run) => run !== undefined && run.ended_at !== null) as Run[];
  for (const run of ended) {
    await removeWorkspace(dir, run).catch((error: Error) => {
      console.error(`the workspace of run ${run.id} is still there: ${error.message}`);
    });
  }
}

/** The project's folder in the work folder, which need not exist yet. */
function projectFolder(dir: string, { id }: Project): string {
  const work = realPath(workDir(dir));
  const data = realPath(dir);
  if (contains(work, data) || contains(data, work)) {
    throw new Error(`the work folder ${work} has to be apart from the data folder ${data}`);
  }
  return join(work, id);
}

function contains(folder: string, path: string): boolean {
  return relative(folder, path).split(sep)[0] !== "..";
}

/** Whether the folder is there. Throws when something else has its place, such as a link to one. */
function isFolder(path: string): boolean {
  const found = lstatSync(path, { throwIfNoEntry: false });
  if (found && !found.isDirectory()) throw new Error(`${path} is not a folder`);
  return found !== undefined;
}

function ensureFolder(path: string): void {
  if (!isFolder(path)) mkdirSync(path, { mode: 0o700 });
}

const OWNER = "owner";

/**
 * Notes in a new folder which run it is of, and refuses the folder of another. With another data
 * folder the numbers of the runs begin again.
 */
function claim(folder: string, run: Owner): void {
  const note = join(folder, OWNER);
  const mark = `run ${run.id}, started at ${run.started_at}\n`;
  const noted = existsSync(note) ? readFileSync(note, "utf8") : "";
  if (noted === mark) return;
  // A runner that was killed while it wrote the note leaves it empty, and nothing beside it.
  if (noted !== "" || readdirSync(folder).some((name) => name !== OWNER)) {
    throw new Error(`${folder} belongs to another run`);
  }
  writeFileSync(note, mark);
}
