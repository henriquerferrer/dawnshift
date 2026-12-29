// The demo as it runs, with a build of its own. What its runs go through is in scripted.test.ts, and
// what it looks like on a phone in e2e/demo.spec.ts.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { connect } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { App, freePort } from "../e2e/app.ts";
import { Demo } from "../e2e/demo.ts";
import { readAnswer, sendCommand } from "../src/core/commands.ts";
import type { CommandAnswer } from "../src/core/contract.ts";
import { type Db, type Mode, openDb, write } from "../src/core/db/open.ts";
import { answerQuestion, readWaiting } from "../src/core/questions.ts";
import { openRun, readRun } from "../src/core/runs.ts";
import { databasePath } from "../src/core/settings.ts";
import { PROJECT } from "../src/runner/stages/scripted.ts";
import { build, copyProject, gitEnv } from "./build.ts";

const PATIENCE = { timeout: 60_000 };
let copy: string;
const demos: Demo[] = [];

beforeAll(() => {
  copy = copyProject();
  const { status, output } = build(copy);
  if (status !== 0) throw new Error(output);
}, 120_000);

afterEach(async () => {
  await Promise.all(demos.splice(0).map((demo) => demo.remove()));
});

afterAll(() => {
  if (copy) rmSync(copy, { recursive: true });
});

function newDemo(address?: string, programs?: string[]): Demo {
  const demo = new Demo(address, programs);
  demos.push(demo);
  return demo;
}

/** An address of this computer on a network, which takes the part of the one that Tailscale gives. */
function networkAddress(): string {
  const found = Object.values(networkInterfaces())
    .flatMap((addresses) => addresses ?? [])
    .find(({ family, internal }) => family === "IPv4" && !internal);
  if (!found) throw new Error("this test needs a computer that is on a network");
  return found.address;
}

/** The addresses of this computer that a program could listen on. */
const ADDRESSES = [
  "127.0.0.1",
  ...Object.values(networkInterfaces()).flatMap((list) =>
    (list ?? []).filter(({ scopeid }) => !scopeid).map(({ address }) => address),
  ),
];

const answers = (host: string, port: number) =>
  new Promise<boolean>((done) => {
    const socket = connect({ host, port, timeout: 1000 });
    const end = (answered: boolean) => {
      socket.destroy();
      done(answered);
    };
    socket.on("connect", () => end(true));
    socket.on("error", () => end(false));
    socket.on("timeout", () => end(false));
  });

async function whichAnswer(port: number): Promise<string[]> {
  const hosts = [...new Set(ADDRESSES)];
  const found = await Promise.all(hosts.map((host) => answers(host, port)));
  return hosts.filter((_, index) => found[index]);
}

test("the demo listens on the Tailscale address only, and an ordinary start after it on 127.0.0.1 only", async () => {
  const address = networkAddress();
  const demo = newDemo(address);
  const url = new URL(await demo.start(copy));
  expect(url.protocol).toBe("http:");
  expect(url.hostname).toBe(address);
  expect(demo.output).toContain("on your phone");
  expect(await whichAnswer(Number(url.port))).toEqual([address]);

  // Also while the demo is there, and whatever address is in its environment.
  const app = new App(await freePort(), copy);
  try {
    for (const env of [{}, { ...demo.env, HOST: address, NITRO_HOST: address }]) {
      await app.start(env as Record<string, string>);
      expect(await whichAnswer(app.port)).toEqual(["127.0.0.1"]);
      expect((await fetch(`${app.url}/waiting`, { redirect: "manual" })).status).toBe(307);
      await app.kill();
      await demo.stop();
    }
  } finally {
    await app.kill();
    rmSync(app.dataDir, { recursive: true });
  }
}, 90_000);

test.each([
  ["without Tailscale", undefined],
  // What it says when it was connected and is not any more. No computer has this one.
  ["with a Tailscale address that is not there", "192.0.2.1"],
])(
  "%s the demo listens on 127.0.0.1 and says that a phone cannot open it",
  async (_, address) => {
    const demo = newDemo(address);
    const url = new URL(await demo.start(copy));
    expect(url.hostname).toBe("127.0.0.1");
    expect(demo.output).toContain("A phone cannot open it");
    expect(await whichAnswer(Number(url.port))).toEqual(["127.0.0.1"]);
  },
  60_000,
);

/** Asks as a device would that knows this computer by the name `host`. */
function ask(url: string, host: string, init: { method?: string; origin?: string } = {}) {
  return new Promise<{ status: number | undefined; text: string }>((done, fail) => {
    const headers = { Host: host, ...(init.origin && { Origin: init.origin }) };
    request(url, { method: init.method ?? "GET", headers }, async (response) => {
      let text = "";
      for await (const chunk of response) text += chunk;
      done({ status: response.statusCode, text });
    })
      .on("error", fail)
      .end();
  });
}

test("a demo opens for a device that is not paired, at any name, but not to a page of another site", async () => {
  const url = await newDemo().start(copy);
  for (const host of [new URL(url).host, "mini.example.ts.net:1234"]) {
    const waiting = await ask(`${url}/waiting`, host);
    expect(waiting).toMatchObject({ status: 200, text: expect.stringContaining("Waiting</h1>") });
    const pair = await ask(`${url}/pair`, host);
    expect(pair).toMatchObject({ status: 200, text: expect.stringContaining("Pair this device") });

    const write = { method: "POST", origin: `http://${host}` };
    expect((await ask(`${url}/waiting`, host, write)).status).not.toBe(403);
    for (const origin of ["https://other.example.com", "null"]) {
      expect((await ask(`${url}/waiting`, host, { ...write, origin })).status).toBe(403);
    }
    expect((await ask(`${url}/waiting`, host, { method: "POST" })).status).toBe(403);
  }
}, 60_000);

test.each<[string, Mode, readonly string[]]>([
  ["the app of a demo", "normal", ["scripts/demo.ts", "app", "127.0.0.1"]],
  ["the runner of a demo", "normal", ["scripts/demo.ts", "runner"]],
  ["the app", "demo", ["scripts/start-app.ts"]],
  ["the runner", "demo", ["src/runner/main.ts"]],
])(
  "%s does not start on a database in %s mode",
  (_, mode, args) => {
    const dir = mkdtempSync(join(tmpdir(), "dawnshift-mode-"));
    openDb(databasePath(dir), mode).close();
    const { status, stderr } = spawnSync(process.execPath, args, {
      env: { ...process.env, DAWNSHIFT_DATA_DIR: dir },
      encoding: "utf8",
      timeout: 20_000,
    });
    expect(stderr).toContain(`was created in ${mode} mode and cannot be opened in`);
    expect(status).toBe(1);
    rmSync(dir, { recursive: true });
  },
  30_000,
);

/** When each file of the project was last changed, but for the packages. */
const filesOf = (root: string) =>
  readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((path) => !path.startsWith("node_modules"))
    .map((path) => [path, statSync(join(root, path)).mtimeMs]);

test("a demo runs no other program, writes only in its two folders, and removes them", async () => {
  const demo = newDemo();
  const before = filesOf(copy);
  // As if the owner had a data folder of their own there.
  const real = join(demo.home, "real");
  await demo.start(copy, { DAWNSHIFT_DATA_DIR: real });
  expect(demo.folders).toHaveLength(2);
  const db = openDb(databasePath(demo.dataDir), "demo");
  try {
    const done = async (kind: string, payload?: unknown): Promise<CommandAnswer> => {
      const id = sendCommand(db, kind, payload);
      await expect.poll(() => readAnswer(db, id), PATIENCE).toBeDefined();
      return readAnswer(db, id) as CommandAnswer;
    };
    const start = async (featureId: string) => {
      expect(await done("start", { projectId: PROJECT.id, featureId })).toMatchObject({ ok: true });
      return openRun(db)?.id as number;
    };
    const until = (id: number, status: string) =>
      expect.poll(() => readRun(db, id)?.run.status, PATIENCE).toBe(status);

    const first = await start("F1.1");
    await until(first, "waiting_answer");
    answerFirst(db);
    await until(first, "merged");
    const second = await start("F1.3");
    await until(second, "stuck");
    expect(await done("retry", { id: second })).toMatchObject({ ok: true });
    await expect.poll(() => readRun(db, second)?.run.pr_number, PATIENCE).toBeGreaterThan(0);
    expect(await done("stop", { id: second })).toMatchObject({ ok: true });
    await until(second, "stopped");
    const closed = () => readRun(db, second)?.events.some(({ kind }) => kind === "closed");
    await expect.poll(closed, PATIENCE).toBe(true);

    expect(await done("refresh")).toMatchObject({ ok: true });
    expect(await done("doctor")).toMatchObject({ ok: false });
    subscribe(db);
    expect(await done("test_alert")).toMatchObject({
      ok: false,
      reason: expect.stringContaining("a demo sends no alerts"),
    });
  } finally {
    db.close();
  }

  expect(demo.calls.filter((call) => !call.startsWith("tailscale "))).toEqual([]);
  expect(readdirSync(demo.home)).toEqual([]);
  expect(filesOf(copy)).toEqual(before);
  expect(demo.folders).toHaveLength(2);
  expect(await demo.stop()).toBe(0);
  expect(demo.folders).toEqual([]);
}, 180_000);

test("just demo leaves the build that the ordinary app runs from as it is", async () => {
  const owners = copyProject();
  const app = new App(await freePort(), owners);
  try {
    cpSync("justfile", join(owners, "justfile"));
    expect(build(owners).status).toBe(0);
    await app.start();
    // As a pull does while the app runs.
    const page = join(owners, "src/app/auth/PairForm.tsx");
    const text = readFileSync(page, "utf8");
    expect(text).toContain("Pair this device");
    writeFileSync(page, text.replace("Pair this device", "Pair this newer device"));
    const before = filesOf(owners);

    // The build needs git.
    const demo = newDemo(undefined, []);
    const url = await demo.start(owners, gitEnv(), ["just", "demo"]);
    expect(await (await fetch(`${url}/pair`)).text()).toContain("Pair this newer device");
    expect(filesOf(owners)).toEqual(before);
    // The first page that the ordinary app is asked for, with its script.
    const html = await (await fetch(`${app.url}/pair`)).text();
    expect(html).toContain("Pair this device");
    const script = /\/assets\/[\w-]+\.js/.exec(html)?.[0];
    expect((await fetch(`${app.url}${script}`)).status).toBe(200);

    expect(demo.folders).toHaveLength(2);
    await demo.stop("SIGTERM");
    expect(demo.folders).toEqual([]);
    expect(filesOf(owners)).toEqual(before);
    expect(readdirSync(demo.home)).toEqual([]);
  } finally {
    await app.kill();
    rmSync(app.dataDir, { recursive: true });
    rmSync(owners, { recursive: true });
  }
}, 90_000);

test("a demo whose app cannot be built says so, and leaves no folder", async () => {
  // Its git does not work, and the build needs that.
  const demo = newDemo();
  const command = [process.execPath, "scripts/demo.ts"] as [string, string];
  await expect(demo.start(copy, {}, command)).rejects.toThrow("could not be built");
  expect(await demo.stop()).toBe(1);
  expect(demo.folders).toEqual([]);
}, 60_000);

test("a demo that is stopped while it builds the app leaves no folder", async () => {
  const demo = newDemo(undefined, []);
  const command = [process.execPath, "scripts/demo.ts"] as [string, string];
  const started = demo.start(copy, gitEnv(), command).catch(() => "stopped");
  await expect.poll(() => demo.folders.length, PATIENCE).toBe(2);
  expect(await demo.stop("SIGTERM")).toBe(0);
  expect(await started).toBe("stopped");
  expect(demo.folders).toEqual([]);
}, 60_000);

/** Tries, in each of the two programs of a demo, what these may not do, and prints how that went. */
const TRY = `
  import { spawnSync } from "node:child_process";
  import { writeFileSync } from "node:fs";
  const program = process.argv[2];
  const tries = {
    write: () => writeFileSync(process.env.HOME + "/tried", ""),
    run: () => { const { error } = spawnSync("git"); if (error) throw error; },
  };
  if (program === "app" || program === "runner") {
    for (const [what, go] of Object.entries(tries)) {
      let how = "it can";
      try { go(); } catch (error) { how = error.code; }
      console.error("<" + program + " " + what + ": " + how + ">");
    }
  }`;

test("the programs of a demo cannot run a program or write in another folder", async () => {
  const demo = newDemo();
  const load = `--import=data:text/javascript,${encodeURIComponent(TRY)}`;
  await demo.start(copy, { NODE_OPTIONS: load });
  expect(demo.output.match(/<.*>/g)?.sort()).toEqual([
    "<app run: ERR_ACCESS_DENIED>",
    "<app write: ERR_ACCESS_DENIED>",
    "<runner run: ERR_ACCESS_DENIED>",
    "<runner write: ERR_ACCESS_DENIED>",
  ]);
  expect(readdirSync(demo.home)).toEqual([]);
  expect(demo.calls.filter((call) => !call.startsWith("tailscale "))).toEqual([]);
}, 60_000);

function answerFirst(db: Db): void {
  const [question] = readWaiting(db).questions;
  if (!question?.options[0]) throw new Error("there is no question");
  answerQuestion(db, { id: question.id, option: question.options[0].label });
  write(db, () => db.prepare("UPDATE questions SET send_at = 1").run());
}

/** Has the demo's one device get alerts, at a push service that there is. */
function subscribe(db: Db): void {
  write(db, () =>
    db.exec(`INSERT INTO push_subscriptions (device_id, endpoint, p256dh, auth)
      SELECT id, 'https://web.push.apple.com/1', 'p', 'a' FROM devices`),
  );
}

test.each(["SIGTERM", "SIGHUP"] as const)(
  "%s ends a demo with its programs and folders",
  async (signal) => {
    const demo = newDemo();
    const { port } = new URL(await demo.start(copy));
    expect(await demo.stop(signal)).toBe(0);
    expect(await whichAnswer(Number(port))).toEqual([]);
    expect(demo.folders).toEqual([]);
  },
  60_000,
);

function isFree(lock: Database.Database): boolean {
  try {
    lock.exec("BEGIN EXCLUSIVE");
    return true;
  } catch {
    return false;
  }
}

test("the programs of a demo that is killed end by themselves", async () => {
  const demo = newDemo();
  const { port } = new URL(await demo.start(copy));
  await demo.stop("SIGKILL");
  await expect.poll(() => whichAnswer(Number(port)), PATIENCE).toEqual([]);
  // The system lets go of the runner's lock when that ends.
  const lock = new Database(join(demo.dataDir, "runner.lock"), { timeout: 0 });
  await expect.poll(() => isFree(lock), PATIENCE).toBe(true);
  lock.close();
}, 60_000);
