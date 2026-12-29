// `just update` with stand-ins for the programs of a Mac. The build, the app, git and the runner's
// loop are the real ones, the stages of a run are scripted, and the tests go on from each other.
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterAll, beforeAll, expect, test } from "vitest";
import { freePort } from "../e2e/app.ts";
import { askApp } from "../src/cli/health.ts";
import { saveSubscription, subscriptions } from "../src/core/alerts.ts";
import { readAnswer, sendCommand, withdrawCommand } from "../src/core/commands.ts";
import { MIGRATIONS } from "../src/core/db/migrations/index.ts";
import { type Db, schemaVersion, write } from "../src/core/db/open.ts";
import { copyDatabase } from "../src/core/db/undo.ts";
import { createPairingCode, pairDevice, pairedDevice } from "../src/core/devices.ts";
import { undoAnswer } from "../src/core/questions.ts";
import { type Run, readRun } from "../src/core/runs.ts";
import { databasePath, readSettings } from "../src/core/settings.ts";
import { updatePath } from "../src/core/update.ts";
import { Fixture, gitIn, item, put } from "../src/runner/projects/fixture.ts";
import { copyProject } from "./build.ts";
import { launchdFileOf, Mac } from "./mac.ts";

/** Enough for a program to start on a busy machine. */
const PATIENCE = 30_000;
const domain = `gui/${process.getuid?.()}`;

/** The repository that Dawnshift is updated from. */
let origin: string;
/** The owner's copy of it, which Dawnshift is installed from. */
let copy: string;
let caduceus: Fixture;
let mac: Mac;
/** The latest version that works. */
let good: string;

const inData = (name: string) => join(mac.dataDir, name);
const text = (name: string) => readFileSync(join(origin, name), "utf8");

/** Changes a part of a file of Dawnshift. */
function changed(name: string, from: string, to: string): Record<string, string> {
  expect(text(name)).toContain(from);
  return { [name]: text(name).replace(from, to) };
}

/** Commits the files to the repository. Returns the version that has them. */
function release(files: Record<string, string>): string {
  put(origin, files);
  gitIn(origin, "add", "--all");
  gitIn(origin, "commit", "--quiet", "--message", "a change");
  return `0.0.0+${gitIn(origin, "rev-parse", "--short=12", "HEAD")}`;
}

beforeAll(async () => {
  origin = copyProject();
  for (const name of ["agents", "vendor", "justfile"]) {
    cpSync(name, join(origin, name), { recursive: true });
  }
  caduceus = new Fixture();
  caduceus.commit(item("F1.1"));
  const described = JSON.parse(text("scripts/caduceus.json"));
  gitIn(origin, "init", "--quiet", "-b", "trunk");
  // Otherwise git can pack the files of a commit in the background while they are being cloned.
  gitIn(origin, "config", "maintenance.auto", "false");
  good = release({
    ".gitignore": "node_modules\n.output\n.tanstack\n",
    "scripts/caduceus.json": JSON.stringify({ ...described, repo: caduceus.origin }),
    "test/scripted-run.worker.ts": readFileSync("test/scripted-run.worker.ts", "utf8"),
    ...changed("scripts/launchd.ts", "src/runner/main.ts", "test/scripted-run.worker.ts"),
    // The tests of an update that fails would take longer than they need to.
    ...changed("scripts/update.ts", "PATIENCE = 60_000", "PATIENCE = 30_000"),
  });

  mac = new Mac();
  // As Homebrew has it, which removes the program behind the link with the next version of Node.
  symlinkSync(process.execPath, join(mac.root, "bin/node"));
  copy = join(mac.root, "copy");
  gitIn(mac.root, "clone", "--quiet", origin, copy);
  mkdirSync(mac.dataDir);
  writeFileSync(inData("settings.json"), JSON.stringify({ port: await freePort() }));
  writeFileSync(inData("claude-token"), "sk-ant-oat01-typed-by-the-owner");
  const { output, status } = await mac.run(copy, "bash", "scripts/install-service.sh");
  expect(status, output).toBe(0);
}, 300_000);

afterAll(() => {
  mac?.remove();
  caduceus?.remove();
  // git may still be tidying up there.
  if (origin) rmSync(origin, { recursive: true, maxRetries: 5, retryDelay: 200 });
});

const update = () => mac.run(copy, "bash", "scripts/update.sh");
const command = () => join(mac.home, ".local/bin/dawnshift");

/** Reads the database, whatever version it is of. */
function read(sql: string): unknown {
  const db = new Database(databasePath(mac.dataDir), { fileMustExist: true });
  try {
    return db.prepare(sql).pluck().get();
  } finally {
    db.close();
  }
}

/** The versions that the app and the runner report now. */
async function versions(): Promise<unknown[]> {
  const app = await askApp(readSettings(mac.dataDir));
  const isBeating = `beat_at > ${Date.now() - 10_000}`;
  return [app?.health?.version, read(`SELECT version FROM runner_status WHERE ${isBeating}`)];
}
const bothRun = (version: string) =>
  expect.poll(versions, { timeout: PATIENCE }).toEqual([version, version]);

/** A program that ends at once. */
const BROKEN = "throw new Error('this version does not start');\n";

/** A table that some of the releases below add to the database. */
const LATER = "CREATE TABLE later (n INTEGER) STRICT";
const addsATable = () =>
  changed(
    "src/core/db/migrations/index.ts",
    "  alerts,\n]",
    `  alerts,\n  (db) => db.exec("${LATER}"),\n]`,
  );

/** Opens the database as it is. Unlike `openDb`, it never changes the tables, also not during an undo. */
async function withDb<T>(fn: (db: Db) => T | Promise<T>): Promise<T> {
  const db = new Database(databasePath(mac.dataDir), { fileMustExist: true, timeout: 10_000 });
  db.pragma("query_only = ON");
  try {
    return await fn(db);
  } finally {
    db.close();
  }
}

/** What launchd runs, what its files and the command say, and the folders that the files lead to. */
function installed() {
  const agents = ["app", "runner"].map((name) =>
    join(mac.home, `Library/LaunchAgents/dawnshift.${name}.plist`),
  );
  const files = [...agents, command()];
  return {
    services: mac.services,
    files: files.map((path) => readFileSync(path, "utf8")),
    folders: agents.map((path) => launchdFileOf(path).cwd),
    nodes: agents.map((path) => launchdFileOf(path).program[0]),
  };
}
const onTrial = () => existsSync(updatePath(mac.dataDir));

const number = (name: string) =>
  existsSync(inData(name)) ? Number(readFileSync(inData(name), "utf8")) : 0;

/** Waits until a stage of the run is at work that was not before. Returns its process. */
async function stageAfter(before: number): Promise<number> {
  const now = () => number("stage.pid");
  await expect.poll(() => now() !== before && now(), { timeout: PATIENCE }).toBeGreaterThan(0);
  return now();
}

/** Runs an update that has to end without having done anything. Returns what it says. */
async function refusedUpdate(): Promise<string> {
  const [before, calls] = [installed(), mac.calls.length];
  const { output, status } = await update();
  expect(status, output).toBe(1);
  expect(mac.calls.slice(calls).filter((call) => !/^launchctl print /.test(call))).toEqual([]);
  expect(installed()).toEqual(before);
  expect(onTrial()).toBe(false);
  return output;
}

test("an update that could not be undone, because the copy that runs was changed, is refused", async () => {
  await bothRun(good);
  const runner = text("test/scripted-run.worker.ts");
  const migrations = text("src/core/db/migrations/index.ts");
  const pulled = release({ "test/scripted-run.worker.ts": BROKEN, ...addsATable() });
  gitIn(copy, "pull", "--quiet");
  const output = await refusedUpdate();
  const [old, now] = [good, pulled].map((version) => version.replace(/.*\+/, ""));
  expect(output).toContain(`git checkout ${old}`);
  expect(output).toContain(now);
  expect(output).toContain("just install-service");
  expect(await versions()).toEqual([good, good]);

  // Nor when neither program is there to say what it is.
  for (const name of ["app", "runner"]) {
    await mac.run("/", "launchctl", "bootout", `${domain}/dawnshift.${name}`);
  }
  expect(await refusedUpdate()).toContain("just install-service");

  gitIn(copy, "checkout", "--quiet", old as string);
  for (const name of ["app", "runner"]) {
    const plist = join(mac.home, `Library/LaunchAgents/dawnshift.${name}.plist`);
    await mac.run("/", "launchctl", "bootstrap", domain, plist);
  }
  await bothRun(good);

  // Or when it is changed during the build.
  const before = installed();
  const builds = () => mac.calls.filter((call) => call === "just build").length;
  const earlier = builds();
  const updating = update();
  await expect.poll(builds, { timeout: PATIENCE }).toBeGreaterThan(earlier);
  gitIn(copy, "checkout", "--quiet", now as string);
  const late = await updating;
  expect(late.status).toBe(1);
  expect(late.output).toContain(`git checkout ${old}`);
  expect(late.output).toContain("nothing that runs was changed");
  expect(installed()).toEqual(before);
  gitIn(copy, "checkout", "--quiet", old as string);

  release({
    "test/scripted-run.worker.ts": runner,
    "src/core/db/migrations/index.ts": migrations,
  });
}, 120_000);

/** Runs an update, and kills it while the new version is on trial. */
async function killedUpdate(): Promise<void> {
  const program = spawn("bash", ["scripts/update.sh"], { cwd: copy, env: mac.env, detached: true });
  await expect.poll(onTrial, { timeout: 60_000 }).toBe(true);
  await expect.poll(() => Object.keys(mac.services).length, { timeout: PATIENCE }).toBe(2);
  process.kill(-(program.pid as number), "SIGKILL");
  await once(program, "exit");
  expect(onTrial()).toBe(true);
}

test("an update that was killed is not undone with a copy that was changed since, and can be after that", async () => {
  const { files } = installed();
  const start = text("scripts/start-app.ts");
  const migrations = text("src/core/db/migrations/index.ts");
  const bad = release({ "scripts/start-app.ts": BROKEN, ...addsATable() });
  await killedUpdate();
  // Its runner is the one that changes the tables here.
  await expect.poll(async () => (await versions())[1], { timeout: PATIENCE }).toBe(bad);
  gitIn(copy, "fetch", "--quiet");
  gitIn(copy, "checkout", "--quiet", "origin/trunk");

  const [before, calls] = [installed(), mac.calls.length];
  const refused = await update();
  expect(refused.status).toBe(1);
  const old = good.replace(/.*\+/, "");
  expect(refused.output).toContain(`git checkout ${old}`);
  expect(refused.output).not.toContain("is undone");
  expect(mac.calls.slice(calls).filter((call) => /^launchctl boot/.test(call))).toEqual([]);
  expect(installed()).toEqual(before);
  expect(onTrial()).toBe(true);
  const kept = new Database(inData("before-update.db"), { readonly: true });
  expect(schemaVersion(kept)).toBe(MIGRATIONS.length);
  kept.close();

  // What it says to do works.
  gitIn(copy, "checkout", "--quiet", old);
  const { output, status } = await update();
  expect(status).toBe(1);
  expect(output).toContain("The earlier update is undone");
  expect(installed().files).toEqual(files);
  await bothRun(good);
  expect(read("PRAGMA user_version")).toBe(MIGRATIONS.length);
  expect(onTrial()).toBe(false);
  release({ "scripts/start-app.ts": start, "src/core/db/migrations/index.ts": migrations });
}, 180_000);

test("an update during a run lets it carry on, in a container from the new image", async () => {
  await bothRun(good);
  const start = await withDb((db) =>
    sendCommand(db, "start", { projectId: "caduceus", featureId: "F1.1" }),
  );
  await withDb((db) =>
    expect
      .poll(() => readAnswer(db, start), { timeout: PATIENCE })
      .toEqual({ ok: true, result: { id: 1 } }),
  );
  const stage = await stageAfter(0);
  const image = readFileSync(inData("stage.image"), "utf8");
  const calls = mac.calls.length;
  const [before] = await versions();

  const gate = "src/runner/container/gate.ts";
  good = release({ [gate]: `${text(gate)}// Another version of it.\n` });
  const { output, status } = await update();
  expect(status, output).toBe(0);
  expect(output).toContain(good);
  // Two builds of one version of the package.
  expect(before).toMatch(/^0\.0\.0\+[0-9a-f]{12}$/);
  expect(good).not.toBe(before);
  expect(await versions()).toEqual([good, good]);

  await stageAfter(stage);
  expect(readFileSync(inData("stage.image"), "utf8")).toMatch(/^dawnshift-agent:/);
  expect(readFileSync(inData("stage.image"), "utf8")).not.toBe(image);
  const run = await withDb((db) => readRun(db, 1));
  expect(run?.run).toMatchObject({ status: "running", stage: "build", attempts: 0 });
  expect(run?.events.map(({ kind }) => kind)).toEqual(["started"]);

  // Both programs went on until the new version was ready to start.
  const made = mac.calls.slice(calls);
  const stops = made.findIndex((call) => call.startsWith("launchctl bootout"));
  for (const call of ["pnpm install --frozen-lockfile", "just build", "just agent-image"]) {
    expect(made.indexOf(call), call).toBeGreaterThanOrEqual(0);
    expect(made.indexOf(call), call).toBeLessThan(stops);
  }
  expect(onTrial()).toBe(false);
  expect(readdirSync(mac.dataDir).filter((name) => /before-update/.test(name))).toEqual([]);
}, 180_000);

test("the services and the command are those of the new version, also after another install from the old copy", async () => {
  const { folders, nodes } = installed();
  expect(nodes).toEqual([join(mac.root, "bin/node"), join(mac.root, "bin/node")]);
  expect(new Set(folders).size).toBe(1);
  expect(folders[0]).not.toBe(copy);
  expect(readFileSync(command(), "utf8")).toContain(folders[0]);
  const { output, status } = await mac.run(copy, "bash", "scripts/install-service.sh");
  expect(status, output).toBe(0);
  expect(installed().folders).toEqual(folders);
  await bothRun(good);
}, 180_000);

test("without a newer version nothing is done", async () => {
  const before = installed();
  const { output, status } = await update();
  expect(status, output).toBe(0);
  expect(output).toContain("up to date");
  expect(installed()).toEqual(before);
}, 60_000);

test("a failed build changes nothing that is running", async () => {
  const before = installed();
  const config = text("vite.config.ts");
  release({ "vite.config.ts": "throw new Error('no build today');" });
  const { output, status } = await update();
  expect(status).toBe(1);
  expect(output).toContain("no build today");
  expect(output).toContain("nothing that runs was changed");
  expect(installed()).toEqual(before);
  expect(await versions()).toEqual([good, good]);
  expect(onTrial()).toBe(false);
  release({ "vite.config.ts": config });
}, 60_000);

test("a file of the owner in the place of the command is left alone", async () => {
  const ours = readFileSync(command(), "utf8");
  writeFileSync(command(), "#!/bin/sh\necho mine\n");
  release({ "README.md": "A newer version.\n" });
  expect(await refusedUpdate()).toContain(command());
  expect(readFileSync(command(), "utf8")).toContain("mine");
  writeFileSync(command(), ours);
}, 60_000);

/** Has the run wait for an answer, with the runner stopped. `sendAt` is when its answer is sent. */
async function waitForAnswer(sendAt: number): Promise<void> {
  await mac.run("/", "launchctl", "bootout", `${domain}/dawnshift.runner`);
  await withDb((db) =>
    write(db, () => {
      db.exec("UPDATE runs SET status = 'waiting_answer'");
      db.prepare(
        `INSERT INTO questions
           (run_id, tool_use_id, prompt, options, asked_at, answer, answered_at, send_at)
         VALUES (1, 'toolu_1', 'Tea or coffee?', '[]', 1, 'Tea', 1, ?)`,
      ).run(sendAt);
    }),
  );
}

const work = () =>
  withDb((db) =>
    ["runs", "run_events", "questions", "commands"].map((table) =>
      db.prepare(`SELECT * FROM ${table}`).all(),
    ),
  );

let app: string;

test("an update whose app does not start is undone, and did no work", async () => {
  await waitForAnswer(1);
  const refresh = await withDb((db) => sendCommand(db, "refresh"));
  // On a busy machine the update takes longer than the minute after which a command has expired.
  await withDb((db) =>
    write(db, () =>
      db.prepare("UPDATE commands SET sent_at = ? WHERE id = ?").run(Date.now() + 600_000, refresh),
    ),
  );
  const [before, stage, { files }] = [await work(), number("stage.pid"), installed()];

  app = text("scripts/start-app.ts");
  const bad = release({ "scripts/start-app.ts": BROKEN, ...addsATable() });
  const updating = update();
  await expect.poll(async () => (await versions())[1], { timeout: 60_000 }).toBe(bad);
  // One after another, also while the version before is put back.
  let isOver = false;
  const typed = (async () => {
    while (!isOver) await mac.run("/", command(), "devices");
  })();
  let looks = 0;
  while (onTrial() && read("PRAGMA user_version") === MIGRATIONS.length + 1) {
    const now = await work();
    // The end can come in between.
    if (!onTrial()) break;
    expect(now).toEqual(before);
    looks++;
    await new Promise((done) => setTimeout(done, 200));
  }
  expect(looks).toBeGreaterThan(10);
  const { output, status } = await updating;
  isOver = true;
  await typed;
  expect(status).toBe(1);
  expect(output).toMatch(/the app .*undone/i);
  expect(output).toContain(`The app is ${good} again, and the runner ${good}.`);
  expect(installed().files).toEqual(files);
  await bothRun(good);
  expect(read("PRAGMA user_version")).toBe(MIGRATIONS.length);

  // And the version before does it.
  await withDb((db) =>
    expect.poll(() => readAnswer(db, refresh), { timeout: PATIENCE }).toMatchObject({ ok: true }),
  );
  await stageAfter(stage);
  expect(await withDb((db) => readRun(db, 1)?.run.status)).toBe("running");
}, 180_000);

test("an update whose runner does not start is undone, and what the owner took back meanwhile stays so", async () => {
  await withDb((db) => write(db, () => db.exec("DELETE FROM questions")));
  await waitForAnswer(Date.now() + 600_000);
  const [kept, lost] = await withDb((db) =>
    [1, 2].map((id) => {
      const paired = pairDevice(db, { code: createPairingCode(db), name: `${id}`, address: "" });
      saveSubscription(db, id, {
        endpoint: `https://web.push.apple.com/${id}`,
        keys: { p256dh: "p", auth: "a" },
      });
      return paired.ok ? paired.token : "";
    }),
  );
  const start = await withDb((db) =>
    sendCommand(db, "start", { projectId: "caduceus", featureId: "F1.1" }),
  );
  const question = read("SELECT id FROM questions") as number;

  const scripted = text("test/scripted-run.worker.ts");
  const bad = release({ "scripts/start-app.ts": app, "test/scripted-run.worker.ts": BROKEN });
  const updating = update();
  await expect.poll(async () => (await versions())[0], { timeout: 60_000 }).toBe(bad);
  expect(onTrial()).toBe(true);
  const stop = await withDb((db) => {
    expect(schemaVersion(db)).toBe(MIGRATIONS.length + 1);
    expect(undoAnswer(db, question)).toBe(true);
    expect(withdrawCommand(db, start)).toBe(true);
    return sendCommand(db, "stop", { id: 1 });
  });
  expect(await mac.run("/", command(), "devices", "remove", "2")).toEqual({
    output: "Removed 2.\n",
    status: 0,
  });
  expect(onTrial()).toBe(true);

  const { output, status } = await updating;
  expect(status).toBe(1);
  expect(output).toMatch(/the runner .*undone/i);
  await bothRun(good);
  await withDb(async (db) => {
    expect(schemaVersion(db)).toBe(MIGRATIONS.length);
    await expect
      .poll(() => readAnswer(db, stop), { timeout: PATIENCE })
      .toMatchObject({ ok: true });
    const runs = db.prepare<[], Run>("SELECT * FROM runs").all();
    expect(runs).toMatchObject([{ id: 1, status: "stopped" }]);
    const row = db.prepare("SELECT claimed_at, withdrawn_at FROM commands WHERE id = ?").get(start);
    expect(row).toEqual({ claimed_at: null, withdrawn_at: expect.any(Number) });
    const asked = db.prepare("SELECT answer, sent_at FROM questions").all();
    expect(asked).toEqual([{ answer: null, sent_at: null }]);
    expect(pairedDevice(db, kept as string)).toBe(1);
    expect(pairedDevice(db, lost as string)).toBeUndefined();
    expect(subscriptions(db).map(({ name }) => name)).toEqual(["1"]);
  });
  release({ "test/scripted-run.worker.ts": scripted });
}, 180_000);

test("an update that was killed half way is undone by the next one", async () => {
  const { files } = installed();
  release({ "scripts/start-app.ts": BROKEN });
  await killedUpdate();

  const install = await mac.run(copy, "bash", "scripts/install-service.sh");
  expect(install.status).toBe(1);
  expect(install.output).toContain("just update");
  const { output, status } = await update();
  expect(status).toBe(1);
  expect(output).toContain("undone");
  expect(installed().files).toEqual(files);
  await bothRun(good);
  expect(onTrial()).toBe(false);
}, 180_000);

/** Leaves things as an update that was cut off does. `root` is the version that can undo it. */
async function cutOff(root: string): Promise<void> {
  const paths = ["app", "runner"].map((name) =>
    join(mac.home, `Library/LaunchAgents/dawnshift.${name}.plist`),
  );
  const files = [...paths, command()].map((path) => ({
    path,
    file: readFileSync(path, "utf8"),
    mode: statSync(path).mode & 0o777,
  }));
  await copyDatabase(databasePath(mac.dataDir), inData("before-update.db"));
  writeFileSync(updatePath(mac.dataDir), JSON.stringify({ root, version: good, files }));
}

test("the copy of the database is kept while the version before does not answer", async () => {
  await cutOff(installed().folders[0] as string);
  await mac.run("/", "launchctl", "bootout", `${domain}/dawnshift.app`);
  // Something else has its port.
  const { port } = readSettings(mac.dataDir);
  const other = createServer((_, response) => response.end("hello")).listen(port, "127.0.0.1");
  await once(other, "listening");
  try {
    const { output, status } = await update();
    expect(status).toBe(1);
    expect(output).toContain("does not answer either");
    expect(output).toContain(inData("before-update.db"));
    expect(existsSync(inData("before-update.db"))).toBe(true);
  } finally {
    other.close();
  }
  await mac.run("/", "launchctl", "kickstart", "-k", `${domain}/dawnshift.app`);
  await bothRun(good);
}, 120_000);

test("an update that nothing can undo any more says how to go on, and that works", async () => {
  await cutOff("/gone");
  const gone = await update();
  expect(gone.status).toBe(1);
  expect(gone.output).toContain("/gone");
  writeFileSync(updatePath(mac.dataDir), "");
  const unreadable = await update();
  expect(unreadable.status).toBe(1);
  for (const { output } of [gone, unreadable]) {
    expect(output).toContain(`rm '${updatePath(mac.dataDir)}'`);
    expect(output).toContain("just install-service");
  }

  rmSync(updatePath(mac.dataDir));
  const { output, status } = await mac.run(copy, "bash", "scripts/install-service.sh");
  expect(status, output).toBe(0);
  await bothRun(good);
}, 120_000);

test("the next good version is installed over one that came from an update", async () => {
  const next = release({ "scripts/start-app.ts": app });
  const { output, status } = await update();
  expect(status, output).toBe(0);
  expect(await versions()).toEqual([next, next]);
  expect(read("PRAGMA user_version")).toBe(MIGRATIONS.length + 1);
  expect(existsSync(inData("before-update.db"))).toBe(false);
  // The one that runs, and the one before it.
  const kept = [next, good].map((version) => version.replace(/.*\+/, "")).sort();
  expect(readdirSync(inData("versions")).sort()).toEqual(kept);
}, 180_000);

test("an update says what it lacks, and does nothing", async () => {
  const other = new Mac();
  try {
    const { output, status } = await other.run(copy, "bash", "scripts/update.sh");
    expect(status).toBe(1);
    expect(output).toContain("just install-service");
    expect([...other.files().keys()]).toEqual([]);
    expect(other.calls).toEqual([]);
  } finally {
    other.remove();
  }
}, 60_000);
