// The loop in a runner of its own, which is killed with no chance to clean up.
import { type ChildProcess, fork, spawn } from "node:child_process";
import { createECDH } from "node:crypto";
import { once } from "node:events";
import { existsSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { publicKey, saveSubscription } from "../../core/alerts.ts";
import { readAnswer, sendCommand } from "../../core/commands.ts";
import type { CommandAnswer, Stage } from "../../core/contract.ts";
import { type Db, openDb, write } from "../../core/db/open.ts";
import { createPairingCode, pairDevice } from "../../core/devices.ts";
import { readFeatures } from "../../core/features.ts";
import { readWaiting } from "../../core/questions.ts";
import { type Run, readRun } from "../../core/runs.ts";
import { databasePath } from "../../core/settings.ts";
import { Worker } from "../../core/two-processes.ts";
import { buildImage, docker } from "../container/docker.ts";
import { Fixture, item } from "../projects/fixture.ts";
import type { Request } from "../questions.worker.ts";
import { createWorkspace } from "../workspace/folders.ts";
import type { Outcome } from "./machine.ts";
import type { Tried } from "./restart.worker.ts";

/** Enough for a process to start on a busy machine. */
const PATIENCE = 30_000;
let fixture: Fixture;
let db: Db;
let runner: ChildProcess | undefined;
/** What the runner that is alive has tried. */
let tried: Tried[];

beforeEach(() => {
  fixture = new Fixture();
  fixture.commit({ ...item("F1.1"), ...item("F1.2") });
  // Without this, runs would get their folders in the home folder of whoever runs the tests.
  const settings = { workDir: join(fixture.root, "work") };
  writeFileSync(join(fixture.dir, "settings.json"), JSON.stringify(settings));
  db = openDb(databasePath(fixture.dir), "normal");
});

afterEach(async () => {
  await kill();
  db.close();
  fixture.remove();
});

function launch(): void {
  const said: Tried[] = [];
  tried = said;
  runner = fork(new URL("./restart.worker.ts", import.meta.url), [fixture.dir], { execArgv: [] });
  runner.on("message", (message: Tried) => said.push(message));
}

async function kill(): Promise<void> {
  if (!runner) return;
  const ended = once(runner, "exit");
  runner.kill("SIGKILL");
  await ended;
  runner = undefined;
}

async function command(kind: string, payload: unknown = null): Promise<CommandAnswer | undefined> {
  return answer(sendCommand(db, kind, payload));
}

async function answer(id: number): Promise<CommandAnswer | undefined> {
  await expect.poll(() => readAnswer(db, id), { timeout: PATIENCE }).toBeDefined();
  return readAnswer(db, id);
}

const start = (featureId: string) => ({ projectId: "example", featureId });
const stagesTried = () => tried.map(({ stage }) => stage);
const triedAre = (...stages: Stage[]) =>
  expect.poll(stagesTried, { timeout: PATIENCE }).toEqual(stages);
const status = () => readRun(db, 1)?.run.status;
const statusIs = (expected: string) => expect.poll(status, { timeout: PATIENCE }).toEqual(expected);
const end = (outcome: Outcome) => runner?.send(outcome);
const QUESTION = {
  text: "Tea or coffee?",
  options: [{ label: "Tea", description: "It is there already." }],
};
const asked: Outcome = { kind: "asked", toolUseId: "toolu_1", question: QUESTION };

test("killed in each stage in turn, a new runner carries on from that stage once", async () => {
  launch();
  expect(await command("start", start("F1.1"))).toEqual({ ok: true, result: { id: 1 } });
  await triedAre("build");
  const steps: [Stage, Outcome, Stage | undefined][] = [
    ["build", { kind: "done" }, "review"],
    ["review", { kind: "findings", findings: ["a name is wrong"] }, "fix"],
    ["fix", { kind: "done" }, "review"],
    ["review", { kind: "done" }, "publish"],
    ["publish", { kind: "done" }, "checks"],
    ["checks", { kind: "merging" }, "merge"],
    ["merge", { kind: "merged" }, undefined],
  ];
  for (const [stage, outcome, then] of steps) {
    await kill();
    launch();
    await triedAre(stage);
    end(outcome);
    if (then) await triedAre(stage, then);
  }
  await statusIs("merged");
  expect(stagesTried()).toEqual(["merge"]);
  expect(readRun(db, 1)).toMatchObject({ run: { attempts: 0, fix_rounds: 1, reason: null } });
}, 300_000);

test("a refused start says whether the refusal was about the feature", async () => {
  fixture.commit({ ...item("F1.2", { status: "blocked" }), ...item("F1.3", { status: "done" }) });
  launch();
  const refusal = async (payload: unknown) => {
    const answer = await command("start", payload);
    return answer?.ok === false ? { ...answer, reason: undefined } : answer;
  };
  expect(await refusal(start("F1.2"))).toEqual({ ok: false, feature: "not_ready" });
  expect(await refusal(start("F1.3"))).toEqual({ ok: false, feature: "done" });
  expect(await refusal(start("F1.4"))).toEqual({ ok: false, feature: "missing" });
  expect(await refusal({ ...start("F1.1"), projectId: "other" })).toEqual({ ok: false });

  renameSync(fixture.origin, `${fixture.origin}-away`);
  expect(await refusal(start("F1.1"))).toEqual({ ok: false });
  renameSync(`${fixture.origin}-away`, fixture.origin);
  expect(await refusal(start("F1.1"))).toEqual({ ok: true, result: { id: 1 } });
  expect(await refusal(start("F1.2"))).toEqual({ ok: false });
}, 120_000);

test("a run that waits for an answer still waits after a restart", async () => {
  launch();
  await command("start", start("F1.1"));
  await triedAre("build");
  end(asked);
  await statusIs("waiting_answer");
  await kill();
  launch();
  // Answered after the runner has looked for work.
  for (const _ of [1, 2]) {
    expect(await command("retry", { id: 1 })).toEqual({
      ok: false,
      reason: "run 1 is waiting_answer, not stuck",
    });
  }
  expect(tried).toEqual([]);
  expect(status()).toBe("waiting_answer");
}, 120_000);

test("an answer is sent once, though both programs are killed before that, and the runner after it", async () => {
  launch();
  await command("start", start("F1.1"));
  await triedAre("build");
  end(asked);
  await statusIs("waiting_answer");
  const row = () => db.prepare("SELECT * FROM questions").all();
  const waiting = row();
  await kill();
  launch();
  // When this is answered, the new runner has looked for work.
  for (const _ of [1, 2]) await command("retry", { id: 1 });
  expect(row()).toEqual(waiting);

  const app = await Worker.start<Request>(
    databasePath(fixture.dir),
    new URL("../questions.worker.ts", import.meta.url),
  );
  const id = readWaiting(db).questions[0]?.id as number;
  const now = Date.now();
  await app.ask({ do: "answer", answer: { id, text: "Cocoa, please\n" }, at: 0, now });
  await app.stop();
  await kill();
  expect(tried).toEqual([]);
  expect(row()).toMatchObject([{ send_at: now + 10_000, sent_at: null }]);

  launch();
  await triedAre("build");
  const answer = { toolUseId: "toolu_1", question: QUESTION, text: "Cocoa, please\n" };
  expect(tried).toEqual([{ run: 1, stage: "build", answer }]);
  const sent = row() as { sent_at: number }[];
  expect(sent[0]?.sent_at).toBeGreaterThanOrEqual(now + 10_000);
  await kill();
  launch();
  await triedAre("build");
  expect(tried).toEqual([{ run: 1, stage: "build", answer }]);
  end({ kind: "done" });
  await triedAre("build", "review");
  expect(tried[1]).toEqual({ run: 1, stage: "review" });
  expect(row()).toEqual(sent);
  const kinds = readRun(db, 1)?.events.map(({ kind }) => kind);
  expect(kinds).toEqual(["started", "asked", "answer", "done"]);
}, 120_000);

test("an alert that could not be sent is sent once by the next runner, with the same keys", async () => {
  let up = false;
  const got: string[] = [];
  const service = createServer((request, response) => {
    request.resume();
    if (up) got.push(request.headers.topic as string);
    response.writeHead(up ? 201 : 503).end();
  }).listen(0, "127.0.0.1");
  await once(service, "listening");
  try {
    launch();
    await expect.poll(() => publicKey(db), { timeout: PATIENCE }).toBeDefined();
    const key = publicKey(db);
    expect(await command("test_alert")).toEqual({
      ok: false,
      reason: expect.stringContaining("no device gets alerts yet"),
    });
    pairDevice(db, { code: createPairingCode(db), name: "iPhone", address: "test" });
    const browser = createECDH("prime256v1");
    saveSubscription(db, 1, {
      endpoint: `http://127.0.0.1:${(service.address() as AddressInfo).port}/push`,
      keys: { p256dh: browser.generateKeys("base64url"), auth: "a".repeat(22) },
    });
    await command("start", start("F1.1"));
    await triedAre("build");
    end(asked);
    const tries = () => db.prepare("SELECT tries FROM alerts").pluck().all();
    await expect.poll(tries, { timeout: PATIENCE }).toEqual([1]);
    expect(await command("test_alert")).toEqual({
      ok: false,
      reason: "iPhone did not get it: the push service answered 503",
    });
    await kill();

    up = true;
    // The minute until the next try is over.
    write(db, () => db.prepare("UPDATE alerts SET next_at = 0").run());
    launch();
    await expect.poll(tries, { timeout: PATIENCE }).toEqual([]);
    expect(got).toEqual(["alert-1"]);
    expect(await command("test_alert")).toEqual({ ok: true, result: { sent: 1 } });
    expect(got).toEqual(["alert-1", expect.stringMatching(/^test-/)]);
    expect(publicKey(db)).toBe(key);
  } finally {
    service.closeAllConnections();
    service.close();
  }
}, 120_000);

test("two start commands at once make one run, and the second is told which", async () => {
  const ids = ["F1.1", "F1.2"].map((id) => sendCommand(db, "start", start(id)));
  launch();
  const answers = await Promise.all(ids.map(answer));
  expect(answers).toEqual([
    { ok: true, result: { id: 1 } },
    { ok: false, reason: "run 1 is still open: F1.1 Feature F1.1" },
  ]);
  expect(db.prepare("SELECT feature_id FROM runs").pluck().all()).toEqual(["F1.1"]);
}, 120_000);

test("a feature that is no longer ready does not start, though the saved list still says so", async () => {
  launch();
  const group = () => readFeatures(db, "example")?.features?.[0]?.group;
  await expect.poll(group, { timeout: PATIENCE }).toBe("ready");
  fixture.commit(item("F1.1", { status: "deferred", premise: "too early" }));
  expect(group()).toBe("ready");
  expect(await command("start", start("F1.1"))).toEqual({
    ok: false,
    reason: expect.stringContaining("F1.1 is not ready: "),
    feature: "not_ready",
  });
  expect(readRun(db, 1)).toBeUndefined();
}, 120_000);

test("killed just after a run has merged, the new runner reads the project again once", async () => {
  launch();
  await command("start", start("F1.1"));
  await triedAre("build");
  // Counts the times a list is saved, by any program.
  write(db, () =>
    db.exec(`
      CREATE TABLE reads (at INTEGER);
      CREATE TRIGGER count_reads AFTER UPDATE ON features
      BEGIN INSERT INTO reads VALUES (new.read_at); END;
    `),
  );
  const reads = () => db.prepare("SELECT count(*) FROM reads").pluck().get() as number;
  for (const kind of ["done", "done", "done"] as const) {
    const count = tried.length;
    end({ kind });
    await expect.poll(() => tried.length, { timeout: PATIENCE }).toBe(count + 1);
  }
  fixture.commit(item("F1.1", { status: "done" }));
  end({ kind: "merged" });
  await statusIs("merged");
  await kill();

  const before = reads();
  launch();
  // Reads take turns, so the ones that began earlier are over when this one is.
  expect(await command("refresh")).toEqual({ ok: true, result: null });
  expect(reads() - before, "one at the start, and one for the command").toBe(2);
  expect(readFeatures(db, "example")?.features).toMatchObject([
    { id: "F1.1", group: "done" },
    { id: "F1.2" },
  ]);
}, 120_000);

test("a Stop that was sent while no runner was there comes before any work", async () => {
  launch();
  await command("start", start("F1.1"));
  await triedAre("build");
  await kill();
  const stop = sendCommand(db, "stop", { id: 1 });
  launch();
  expect(await answer(stop)).toEqual({ ok: true, result: null });
  expect(await command("retry", { id: 1 })).toMatchObject({ ok: false });
  expect(tried).toEqual([]);
  expect(status()).toBe("stopped");
}, 120_000);

test("Dawnshift's own runner starts nothing without a container that is closed", async () => {
  runner = spawn(process.execPath, [resolve("src/runner/main.ts")], {
    env: { ...process.env, DAWNSHIFT_DATA_DIR: fixture.dir },
    stdio: "ignore",
  });
  expect(await command("start", start("F1.1"))).toEqual({
    ok: false,
    reason: expect.stringMatching(
      /^the container for the builder cannot be used: there is no Claude/,
    ),
  });
  await kill();
  runner = spawn(process.execPath, [resolve("src/runner/main.ts")], {
    env: { ...process.env, DAWNSHIFT_DATA_DIR: fixture.dir, DOCKER_HOST: "unix:///nowhere.sock" },
    stdio: "ignore",
  });
  writeFileSync(join(fixture.dir, "claude-token"), "made up");
  expect(await command("start", start("F1.1"))).toEqual({
    ok: false,
    reason: expect.stringContaining("Docker is not running"),
  });
  expect(readRun(db, 1)).toBeUndefined();
}, 120_000);

test("Dawnshift's own runner takes the commands, and begins to build in a container", async () => {
  await buildImage();
  writeFileSync(join(fixture.dir, "claude-token"), "made-up");
  runner = spawn(process.execPath, [resolve("src/runner/main.ts")], {
    env: { ...process.env, DAWNSHIFT_DATA_DIR: fixture.dir },
    stdio: "ignore",
  });
  expect(await command("start", start("F1.1"))).toEqual({ ok: true, result: { id: 1 } });
  const texts = () => readRun(db, 1)?.events.map(({ text }) => text);
  // By then the project is in the run's clone, which git in a container has made.
  await expect
    .poll(texts, { timeout: PATIENCE })
    .toEqual(["Started", "A builder starts on the feature"]);
  const workspace = readRun(db, 1)?.run.workspace ?? "";
  expect(existsSync(join(workspace, "build/repo/roadmap/F1.1.md"))).toBe(true);
  expect(await command("retry", { id: 1 })).toMatchObject({ ok: false });
  expect(await command("stop", { id: 1 })).toEqual({ ok: true, result: null });
  expect(status()).toBe("stopped");
  expect(await command("stop", { id: "1" })).toMatchObject({ ok: false });
  // Goes last, after the run's containers.
  await expect.poll(() => existsSync(workspace), { timeout: PATIENCE }).toBe(false);
}, 900_000);

test("a run that is open when the Mac starts waits for Docker, and is not stuck", async () => {
  await buildImage();
  writeFileSync(join(fixture.dir, "claude-token"), "made-up");
  launch();
  await command("start", start("F1.1"));
  await triedAre("build");
  await kill();

  const socket = join(fixture.root, "docker.sock");
  runner = spawn(process.execPath, [resolve("src/runner/main.ts")], {
    env: { ...process.env, DAWNSHIFT_DATA_DIR: fixture.dir, DOCKER_HOST: `unix://${socket}` },
    stdio: "ignore",
  });
  const texts = () => readRun(db, 1)?.events.map(({ text }) => text);
  await expect.poll(texts, { timeout: PATIENCE }).toHaveLength(2);
  expect(texts()).toEqual(["Started", "Docker is not ready yet, so this waits for it"]);
  expect(status()).toBe("running");

  // Docker is ready now.
  const endpoint = "{{.Endpoints.docker.Host}}";
  const real = process.env.DOCKER_HOST || (await docker("context", "inspect", "-f", endpoint));
  symlinkSync(real.replace("unix://", ""), socket);
  await expect
    .poll(() => texts()?.at(-1), { timeout: 4 * PATIENCE })
    .toBe("A builder starts on the feature");
  const workspace = readRun(db, 1)?.run.workspace ?? "";
  expect(await command("stop", { id: 1 })).toEqual({ ok: true, result: null });
  await expect.poll(() => existsSync(workspace), { timeout: PATIENCE }).toBe(false);
}, 900_000);

test("the workspace of a run that ended goes, also when the runner was killed first; an open run's stays", async () => {
  const create = (id: number) =>
    createWorkspace(fixture.dir, (readRun(db, id) as { run: Run }).run);
  launch();
  await command("start", start("F1.1"));
  await triedAre("build");
  const first = create(1);
  await command("stop", { id: 1 });
  await kill();
  expect(existsSync(first), "its stage never ended").toBe(true);

  launch();
  await command("start", start("F1.2"));
  await triedAre("build");
  const second = create(2);
  await expect.poll(() => existsSync(first), { timeout: PATIENCE }).toBe(false);
  await kill();
  launch();
  await triedAre("build");
  expect(await command("refresh")).toEqual({ ok: true, result: null });
  expect(existsSync(second)).toBe(true);
  await command("stop", { id: 2 });
  end({ kind: "done" });
  await expect.poll(() => existsSync(second), { timeout: PATIENCE }).toBe(false);
}, 120_000);
