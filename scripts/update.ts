// The rest of update.sh, which starts this with the path of the Node that it found. The new version is built beside the one that runs, in a folder of its own.
// Then both programs are stopped, the database is copied, and the launchd files and the command lead
// to the new version. Its runner is on hold until both programs have shown that they work. When they
// do not, all of that goes back to what it was.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import Database from "better-sqlite3";
import { z } from "zod";
import { askApp } from "../src/cli/health.ts";
import { MIGRATIONS } from "../src/core/db/migrations/index.ts";
import { type Db, schemaVersion } from "../src/core/db/open.ts";
import { copyDatabase, putBack, removeDatabase } from "../src/core/db/undo.ts";
import { holdLock } from "../src/core/lock.ts";
import { databasePath, dataDir, logPath, readSettings } from "../src/core/settings.ts";
import { updateLock, updatePath, versionsPath } from "../src/core/update.ts";
import { version } from "../src/runner/version.ts";
import {
  checkLogin,
  command,
  installed,
  refuseOtherCommand,
  services,
  start,
  stop,
} from "./launchd.ts";
import { quoted, run, save } from "./shell.ts";

/** How long both programs have to show that they work, in milliseconds. */
const PATIENCE = 60_000;
/** A heartbeat that is older counts for nothing. The runner sends one every 5 seconds. */
const RECENT = 15_000;

const ROOT = realpathSync(fileURLToPath(new URL("..", import.meta.url)));
const [node = process.execPath, ...options] = process.argv.slice(2);

/** What an update that is under way has to put back. It is saved in `updatePath`. */
const Before = z.object({
  /** The copy of Dawnshift that ran. */
  root: z.string(),
  /** Its version. A `git pull` in that folder makes it another one, which cannot undo the update. */
  version: z.string(),
  /** The launchd files and the command, as they were. */
  files: z.array(z.object({ path: z.string(), file: z.string(), mode: z.int() })),
});
type Before = z.infer<typeof Before>;

/** Reads that. Throws with the way out when the version that could undo the update is not there. */
function before(dir: string): Before {
  const path = updatePath(dir);
  let why = `${path} cannot be read`;
  try {
    const found = Before.parse(JSON.parse(readFileSync(path, "utf8")));
    if (existsSync(found.root)) return found;
    why = `${found.root}, the version before it, is gone. If you moved that folder, put it back and run this again`;
  } catch {
    // It says nothing that helps.
  }
  throw new Error(
    `An earlier update did not finish, and cannot be undone: ${why}.\nTo go on without the way back, run \`rm ${quoted(path)}\` and then \`just install-service\`.`,
  );
}

const databaseCopy = (dir: string) => join(dir, "before-update.db");

type Versions = { app: string | undefined; runner: string | undefined };

/** The versions that the two programs report now. */
async function versions(dir: string, since = Date.now() - RECENT): Promise<Versions> {
  const answer = await askApp(readSettings(dir));
  return { app: answer?.health?.version, runner: heartbeat(databasePath(dir), since) };
}

function heartbeat(path: string, since: number): string | undefined {
  try {
    return look(path, (db) =>
      db
        .prepare<[number], string>("SELECT version FROM runner_status WHERE beat_at >= ?")
        .pluck()
        .get(since),
    );
  } catch {
    // Such as while both programs start and one of them changes the tables.
    return undefined;
  }
}

/** Reads the database as it is. `openDb` refuses that of a newer version, and changes an older one. */
function look<T>(path: string, fn: (db: Db) => T): T {
  const db = new Database(path, { fileMustExist: true });
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

/** What makes this copy of Dawnshift that version again, to be typed in its folder. */
function checkout(version: string): string | undefined {
  const commit = /\+([0-9a-f]+)$/.exec(version)?.[1];
  return commit && `\`git checkout ${commit} && pnpm install --frozen-lockfile\``;
}

/**
 * Throws when an update could not be undone: this copy of Dawnshift is what an undo starts again, so
 * it has to be what runs now. A `git pull` in it makes it another version, beside the old build.
 * Returns its version.
 */
async function checkWayBack(dir: string): Promise<string> {
  const here = version();
  const now = await versions(dir);
  const other = [now.app, now.runner].find((one) => one !== undefined && one !== here);
  const isOlder = look(databasePath(dir), schemaVersion) < MIGRATIONS.length;
  if (!other && !isOlder) return here;
  const typed = checkout(other ?? "");
  const back = typed ? `, or go back with ${typed} there and run this again` : "";
  throw new Error(
    `${ROOT} was changed: it is ${here} now, and what the services started from it is ${other ?? "older"}. So a bad update could not be undone.\nRun \`just install-service\` there to install what it is now${back}.`,
  );
}

/** Runs git and returns what it prints. What it complains about is shown. */
function git(cwd: string, ...args: string[]): string {
  const { status, stdout, error } = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["inherit", "pipe", "inherit"],
  });
  if (error) throw error;
  if (status !== 0) throw new Error(`git ${args[0]} did not work.`);
  return stdout.trim();
}

/** Builds the version in a new folder, and says what leads this Mac to it. Changes nothing else. */
async function prepare(dir: string, repository: string, folder: string) {
  rmSync(folder, { recursive: true, force: true });
  git(ROOT, "clone", "--quiet", "--depth", "1", repository, folder);
  run(folder, "pnpm", "install", "--frozen-lockfile");
  run(folder, "just", "build");
  run(folder, "just", "agent-image");

  // The new version knows best how it is started, and what it calls itself.
  const load = (name: string) => import(pathToFileURL(join(folder, name)).href);
  const next: typeof import("./launchd.ts") = await load("scripts/launchd.ts");
  const { version }: typeof import("../src/runner/version.ts") =
    await load("src/runner/version.ts");
  const files = [...next.services(node, folder, dir), next.command(node, folder, dir)];
  return { files, version: version() };
}

const ours = (dir: string) => services(node, ROOT, dir);

async function stopBoth(dir: string): Promise<void> {
  for (const { label } of ours(dir)) await stop(label);
}

/** Starts this version again. One program that does not start does not keep the other from it. */
function startAgain(dir: string): void {
  for (const service of ours(dir)) {
    try {
      start(service);
    } catch (error) {
      console.error(`${service.label} is not started: ${(error as Error).message}`);
    }
  }
}

/** From here on Ctrl-C or a terminal that is closed does not leave the work half done. */
function finishWhatever(says = "This cannot stop here. It is through in a few minutes."): void {
  for (const name of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(name, () => says && console.log(says));
  }
  // Nobody may be there to read any more.
  for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {});
}

async function update(dir: string): Promise<void> {
  if (!readSettings(dir).origin) {
    throw new Error("The settings have no `origin`, so the app cannot be asked whether it works.");
  }
  checkLogin();
  const repository = git(ROOT, "remote", "get-url", "origin");
  const [newest = ""] = git(ROOT, "ls-remote", repository, "HEAD").split("\t");
  if (!/^[0-9a-f]{40,}$/.test(newest)) throw new Error("The repository has no default branch.");
  const { app, runner } = await versions(dir);
  const isNewest = (version = "") => {
    const [, commit] = version.split("+");
    return commit !== undefined && newest.startsWith(commit);
  };
  if (isNewest(app) && isNewest(runner)) return console.log(`Dawnshift is up to date: ${app}.`);

  await checkWayBack(dir);
  const { path } = command(node, ROOT, dir);
  refuseOtherCommand(path);

  mkdirSync(versionsPath(dir), { recursive: true, mode: 0o700 });
  const folder = join(realpathSync(versionsPath(dir)), newest.slice(0, 12));
  if (folder === ROOT) {
    throw new Error(
      "The newest version is installed, and does not answer. `dawnshift doctor` says more.",
    );
  }
  let next: Awaited<ReturnType<typeof prepare>>;
  let current: string;
  try {
    console.log(`Building the newest version in ${folder}. Dawnshift goes on meanwhile.`);
    next = await prepare(dir, repository, folder);
    // That took minutes.
    current = await checkWayBack(dir);
    refuseOtherCommand(path);
  } catch (error) {
    tidy(dir);
    throw new Error(`${(error as Error).message}\nSo nothing that runs was changed.`);
  }

  finishWhatever();
  try {
    console.log("Stopping both programs, and copying the database.");
    await stopBoth(dir);
    await copyDatabase(databasePath(dir), databaseCopy(dir));
    const files = [...ours(dir), command(node, ROOT, dir)].map(({ path }) => ({
      path,
      file: readFileSync(path, "utf8"),
      mode: statSync(path).mode & 0o777,
    }));
    const saved: Before = { root: ROOT, version: current, files };
    save(updatePath(dir), JSON.stringify(saved), 0o600);
  } catch (error) {
    startAgain(dir);
    removeCopy(dir);
    tidy(dir);
    throw new Error(`${(error as Error).message}\nBoth programs are started again as they were.`);
  }

  try {
    const since = Date.now();
    for (const { path, file } of next.files) save(path, file, statSync(path).mode & 0o777);
    for (const service of ours(dir)) start(service);
    console.log(`Waiting for ${next.version} to show that it works.`);
    await untilHealthy(dir, next.version, since);
    // This lifts the hold. From here on the runner works, so there is no way back.
    rmSync(updatePath(dir));
  } catch (error) {
    const why = (error as Error).message;
    console.error(`${why} Going back to the version before.`);
    await undo(dir);
    throw new Error(
      `${why} The update is undone. What both programs said is in ${logPath(dir, "app")} and ${logPath(dir, "runner")}.`,
    );
  }
  removeCopy(dir);
  tidy(dir, folder);
  console.log(`Dawnshift is updated to ${next.version}.`);
}

/** Throws with what is wrong when the time is up. */
async function untilHealthy(dir: string, version: string, since: number): Promise<void> {
  const deadline = since + PATIENCE;
  for (;;) {
    const { app, runner } = await versions(dir, since);
    if (app === version && runner === version) return;
    if (Date.now() > deadline) {
      const wrong = [
        app !== version && `the app ${app ? `says that it is ${app}` : "does not answer"}`,
        runner !== version &&
          `the runner ${runner ? `says that it is ${runner}` : "has no heartbeat"}`,
      ].filter(Boolean);
      throw new Error(`After ${PATIENCE / 1000} seconds ${wrong.join(" and ")}.`);
    }
    await pause(500);
  }
}

/** Goes back to the version that is in `updatePath`, which is this one. Can be done again. */
async function undo(dir: string): Promise<void> {
  try {
    const { files, version: old } = before(dir);
    const here = version();
    if (here !== old) {
      throw new Error(
        `${ROOT} was changed: it is ${here} now, and the version before the update is ${old}. Go back to that with ${checkout(old)} there.`,
      );
    }
    await stopBoth(dir);
    // Before the database, so that the command leads to the version that can use it.
    for (const { path, file, mode } of files) save(path, file, mode);
    putBack(databasePath(dir), databaseCopy(dir));
    // Not before the new runner is gone, which would begin to work.
    rmSync(updatePath(dir));
  } catch (error) {
    throw new Error(
      `The update could not be undone: ${(error as Error).message}\nDawnshift does no work until it is. The database from before the update is ${databaseCopy(dir)}. \`just update\` tries again.`,
    );
  }
  const since = Date.now();
  startAgain(dir);
  tidy(dir);
  for (;;) {
    const { app, runner } = await versions(dir, since);
    if (app && runner) {
      removeCopy(dir);
      return console.log(`The app is ${app} again, and the runner ${runner}.`);
    }
    if (Date.now() > since + PATIENCE) {
      return console.error(
        `The version before does not answer either. Run \`dawnshift doctor\`. The database from before the update is also in ${databaseCopy(dir)}.`,
      );
    }
    await pause(500);
  }
}

/** Removes the versions that are of no use any more. Keeps this one, and the one in `folder`. */
function tidy(dir: string, folder?: string): void {
  attempt(() => {
    const versions = realpathSync(versionsPath(dir));
    for (const name of readdirSync(versions)) {
      const path = join(versions, name);
      if (path !== ROOT && path !== folder) rmSync(path, { recursive: true, force: true });
    }
  });
}

const removeCopy = (dir: string) => attempt(() => removeDatabase(databaseCopy(dir)));

/** Both programs run without what `remove` does. */
function attempt(remove: () => void): void {
  try {
    remove();
  } catch (error) {
    console.error(`Something old is still there: ${(error as Error).message}`);
  }
}

async function main(): Promise<void> {
  if (options.length > 0) throw new Error("Usage: just update");
  const now = installed();
  if (!now) throw new Error("Dawnshift is not installed here. Run `just install-service` first.");
  // The services' own, whatever this terminal says.
  process.env.DAWNSHIFT_DATA_DIR = now.dir;
  const dir = dataDir();
  const isUnfinished = () => existsSync(updatePath(dir));

  // The version that runs knows its own database. This copy may be one from before it.
  const root = isUnfinished() ? before(dir).root : now.root;
  if (!existsSync(root)) {
    throw new Error(`${root}, which the services run from, is gone. Run \`just install-service\`.`);
  }
  if (realpathSync(root) !== ROOT) {
    const script = join(root, "scripts/update.ts");
    // Ctrl-C reaches both, and the other one decides what it means.
    finishWhatever("");
    process.exitCode = spawnSync(node, [script, node], { stdio: "inherit" }).status ?? 1;
    return;
  }

  holdLock(updateLock(dir), "Another update or an install is under way.");
  if (isUnfinished()) {
    finishWhatever();
    console.log("An earlier update did not finish. Undoing that first.");
    await undo(dir);
    throw new Error("The earlier update is undone. Run this again to update.");
  }
  if (installed()?.root !== now.root)
    throw new Error("Another update was quicker. Run this again.");
  await update(dir);
}

try {
  await main();
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
