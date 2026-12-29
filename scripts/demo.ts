// Shows Dawnshift with a made-up project whose runs follow a script. Started by `just demo`. Nothing
// real is touched: the data and a build of the app are in two temporary folders, which go when the demo
// stops. The app and the runner of a demo may not start a program, and Node lets them write files in
// those folders alone. With `--built=<folder>` it shows the app that was built there.
import { type ChildProcess, fork, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, isIPv4 } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openDb } from "../src/core/db/open.ts";
import { createPairingCode, pairDevice } from "../src/core/devices.ts";
import { projectsPath } from "../src/core/project.ts";
import { runnerAlive } from "../src/core/runner-status.ts";
import { createDataDir, databasePath } from "../src/core/settings.ts";
import { openRunner, runLoop } from "../src/runner/main.ts";
import { PROJECT, scripted, scriptedStages } from "../src/runner/stages/scripted.ts";
import { look } from "./shell.ts";
import { startApp } from "./start-app.ts";

/** How long a scripted stage works, in milliseconds. Long enough to watch it. */
const PAUSE = 2500;
/** How long the two programs have to start, in milliseconds. */
const PATIENCE = 60_000;
const LOCAL = "127.0.0.1";
const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** Starts both programs, and returns once the demo was stopped. `built` is a build to show. */
async function demo(built?: string): Promise<void> {
  const ended = Promise.withResolvers<string | undefined>();
  // Before there is anything to clean up. The rest is over when one of these comes.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => ended.resolve(undefined));
  }
  const folders = ["data", "work"].map((name) =>
    realpathSync(mkdtempSync(join(tmpdir(), `dawnshift-demo-${name}-`))),
  );
  const [data, work] = folders as [string, string];
  const programs: ChildProcess[] = [];
  let problem: string | undefined;
  try {
    const app = built ?? join(data, "build");
    if (!built) {
      const build = startBuild(app);
      programs.push(build);
      const end = once(build, "exit").then(([code]) => code === 0);
      const isBuilt = await Promise.race([ended.promise, end]);
      if (isBuilt === undefined) return;
      if (!isBuilt) throw new Error("The app of the demo could not be built.");
    }
    const { host, port } = await freeAddress();
    fill(data, { port, workDir: work });
    for (const args of [["app", host, app], ["runner"]]) {
      const program = start(args, folders);
      program.on("exit", () => ended.resolve(`The ${args[0]} of the demo has ended.`));
      programs.push(program);
    }
    const url = `http://${host}:${port}`;
    problem = await Promise.race([ended.promise, untilReady(url, data)]);
    if (problem === READY) {
      const how =
        host === LOCAL
          ? "A phone cannot open it, because Tailscale is not connected on this computer, or its command line is not on the PATH."
          : "Open it on your phone, with Tailscale on.";
      console.log(`\nThe demo is at ${url}\n${how}`);
      console.log("Everything in it is made up. Ctrl-C stops it and removes what it saved.\n");
      problem = await ended.promise;
    }
  } finally {
    // Nothing they have is worth a graceful end.
    await Promise.all(programs.map(kill));
    for (const folder of folders) {
      rmSync(folder, { recursive: true, maxRetries: 5, retryDelay: 200 });
    }
  }
  if (problem) throw new Error(problem);
}

/** Builds the app into `folder`, and not where the owner's own app may be running from. */
function startBuild(folder: string): ChildProcess {
  const vite = join(ROOT, "node_modules/vite/bin/vite.js");
  return spawn(process.execPath, [vite, "build"], {
    cwd: ROOT,
    // Node's cache would be one more folder, and would stay.
    env: { ...process.env, DAWNSHIFT_BUILD_DIR: folder, NODE_DISABLE_COMPILE_CACHE: "1" },
    stdio: ["ignore", "inherit", "inherit"],
  });
}

/** A free port on the address that Tailscale gives this computer, else on 127.0.0.1. */
async function freeAddress(): Promise<{ host: string; port: number }> {
  const address = look("tailscale", "ip", "-4")?.trim();
  if (address && isIPv4(address)) {
    try {
      return { host: address, port: await freePort(address) };
    } catch {
      // Tailscale is off, and says which address it had.
    }
  }
  return { host: LOCAL, port: await freePort(LOCAL) };
}

async function freePort(host: string): Promise<number> {
  const server = createServer().listen(0, host);
  await once(server, "listening");
  const address = server.address();
  server.close();
  await once(server, "close");
  if (address === null || typeof address === "string") throw new Error("no port");
  return address.port;
}

/** Makes a data folder that is that of a demo, which the mode of its database says. */
function fill(dir: string, settings: { port: number; workDir: string }): void {
  writeFileSync(join(dir, "settings.json"), JSON.stringify(settings));
  // No more than the app needs. The part that git and GitHub would need is not there.
  writeFileSync(projectsPath(dir), JSON.stringify([PROJECT]));
  const db = openDb(databasePath(dir), "demo");
  // Each device that opens the demo counts as this one.
  pairDevice(db, { code: createPairingCode(db), name: "Any device", address: "demo" });
  db.close();
}

/** Starts one of the two programs, which can do no more than the demo needs. */
function start(args: string[], folders: string[]): ChildProcess {
  const [dir] = folders;
  return fork(import.meta.filename, args, {
    env: { ...process.env, DAWNSHIFT_DATA_DIR: dir },
    execArgv: [
      // Without `--allow-child-process`, so no git, gh or agent. SQLite needs `--allow-addons`.
      ...["--permission", "--allow-addons", "--allow-fs-read=*"],
      ...folders.map((folder) => `--allow-fs-write=${folder}`),
      "--disable-warning=SecurityWarning",
    ],
    // Out of the reach of Ctrl-C, which is for the program that cleans up.
    detached: true,
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
}

async function kill(program: ChildProcess): Promise<void> {
  if (program.exitCode !== null || program.signalCode !== null) return;
  program.kill("SIGKILL");
  await once(program, "exit");
}

const READY = "ready";

/** Returns `READY` once the app answers and the runner works, or what went wrong. */
async function untilReady(url: string, dir: string): Promise<string> {
  const db = openDb(databasePath(dir), "demo");
  try {
    for (const end = Date.now() + PATIENCE; Date.now() < end; ) {
      const answer = await fetch(`${url}/api/health`).catch(() => undefined);
      if (answer?.ok && runnerAlive(db)) return READY;
      await new Promise((done) => setTimeout(done, 100));
    }
    return "The demo did not start within a minute.";
  } finally {
    db.close();
  }
}

/** One of the two programs. It ends when the demo that started it is gone. */
async function run(program: string, host?: string, built?: string): Promise<void> {
  process.on("disconnect", () => process.exit());
  if (program === "app") return startApp("demo", host, built);
  if (program !== "runner") throw new Error(`a demo has no program ${program}`);
  const dir = createDataDir();
  const db = openRunner(dir, "demo");
  runLoop(dir, db, scriptedStages(PAUSE), scripted(db), "demo");
}

try {
  const [program, ...rest] = process.argv.slice(2);
  const built = program?.startsWith("--built=") ? program.slice("--built=".length) : undefined;
  if (program !== undefined && !built) await run(program, ...rest);
  else {
    await demo(built);
    process.exit();
  }
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}
