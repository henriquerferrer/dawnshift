import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { saveSubscription, subscriptions } from "../core/alerts.ts";
import { answerCommand, claimCommand } from "../core/commands.ts";
import type { CommandAnswer, Diagnosis } from "../core/contract.ts";
import { MIGRATIONS } from "../core/db/migrations/index.ts";
import { type Db, openDb, schemaVersion, write } from "../core/db/open.ts";
import { listDevices, pairDevice } from "../core/devices.ts";
import { beat } from "../core/runner-status.ts";
import { databasePath, logPath, type Settings } from "../core/settings.ts";
import { updatePath } from "../core/update.ts";
import { doctor as checkUp } from "./doctor.ts";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dawnshift-cli-"));
});

afterEach(() => rmSync(dir, { recursive: true }));

function dawnshift(...args: string[]) {
  const { stdout, stderr, status } = spawnSync(
    process.execPath,
    [resolve("src/cli/main.ts"), ...args],
    { encoding: "utf8", env: { ...process.env, TZ: "Asia/Kathmandu", DAWNSHIFT_DATA_DIR: dir } },
  );
  return { stdout, stderr, status };
}

/** Pairs a device with the code that the command prints. */
function pairWithPrintedCode(name: string) {
  const { stdout, status } = dawnshift("pair");
  expect(status).toBe(0);
  const code = /^ {2}(\S{8})$/m.exec(stdout)?.[1];
  if (!code) throw new Error(`no code in: ${stdout}`);
  const db = openDb(databasePath(dir), "normal");
  const result = pairDevice(db, { code, name, address: "" });
  db.close();
  expect(result.ok).toBe(true);
  return stdout;
}

test("pair prints the address to open and a code that works", () => {
  writeFileSync(
    join(dir, "settings.json"),
    JSON.stringify({ origin: "https://mini.example.ts.net" }),
  );
  const printed = pairWithPrintedCode("iPhone");
  expect(printed).toContain("https://mini.example.ts.net/pair");
  expect(printed).toContain("10 minutes");
});

test("pair says so when the settings have no origin", () => {
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ port: 7001 }));
  const { stdout, stderr } = dawnshift("pair");
  expect(stdout).toContain("http://127.0.0.1:7001/pair");
  expect(stderr).toContain("origin");
});

test("devices lists the paired devices, and remove revokes one", () => {
  expect(dawnshift("devices")).toMatchObject({ stdout: "No device is paired.\n", status: 0 });
  pairWithPrintedCode("iPhone");
  pairWithPrintedCode("Work laptop");
  const db = openDb(databasePath(dir), "normal");
  const [phone, laptop] = listDevices(db);
  if (!phone || !laptop) throw new Error("the devices are not there");
  saveSubscription(db, phone.id, {
    endpoint: "https://web.push.apple.com/phone",
    keys: { p256dh: "p", auth: "a" },
  });
  const signals = db.prepare("SELECT topic, id FROM changes ORDER BY seq");
  expect(signals.all()).toEqual([{ topic: "alerts", id: "1" }]);

  const { stdout } = dawnshift("devices");
  expect(stdout).toMatch(
    new RegExp(`^${phone.id} +iPhone +paired \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d$`, "m"),
  );
  expect(stdout).toMatch(new RegExp(`^${laptop.id} +Work laptop `, "m"));

  expect(dawnshift("devices", "remove", String(phone.id))).toMatchObject({
    stdout: "Removed iPhone.\n",
    status: 0,
  });
  expect(listDevices(db)).toEqual([laptop]);
  expect(subscriptions(db)).toEqual([]);
  expect(signals.all()).toEqual([
    { topic: "alerts", id: "1" },
    { topic: "alerts", id: "1" },
  ]);
  db.close();
  // Five processes, one after another.
}, 60_000);

/** Starts the command, and returns what it prints once it has ended. */
async function start(...args: string[]) {
  const command = spawn(process.execPath, [resolve("src/cli/main.ts"), ...args], {
    env: { ...process.env, DAWNSHIFT_DATA_DIR: dir },
  });
  let stdout = "";
  let stderr = "";
  command.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  command.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  await once(command, "close");
  return { stdout, stderr, status: command.exitCode };
}

/** Takes the next command as the runner does, and gives this answer. */
async function answerNext(db: Db, answer: CommandAnswer) {
  let claimed: ReturnType<typeof claimCommand>;
  await expect
    .poll(
      () => {
        claimed = claimCommand(db);
        if (claimed) answerCommand(db, claimed.id, answer);
        return claimed;
      },
      { timeout: 15_000 },
    )
    .toBeDefined();
  return claimed;
}

/** Runs `dawnshift test-alert` with a stand-in for the runner that gives this answer. */
async function testAlert(answer: CommandAnswer) {
  const db: Db = openDb(databasePath(dir), "normal");
  const ended = start("test-alert");
  expect(await answerNext(db, answer)).toMatchObject({ kind: "test_alert", payload: null });
  db.close();
  return ended;
}

test("test-alert has the runner send one, and says how many devices it went to", async () => {
  expect(await testAlert({ ok: true, result: { sent: 1 } })).toEqual({
    stdout: "Sent a test alert to 1 device.\n",
    stderr: "",
    status: 0,
  });
  expect(await testAlert({ ok: true, result: { sent: 2 } })).toMatchObject({
    stdout: "Sent a test alert to 2 devices.\n",
  });
}, 60_000);

test("test-alert says what went wrong", async () => {
  expect(await testAlert({ ok: false, reason: "no device gets alerts yet" })).toEqual({
    stdout: "",
    stderr: "The test did not work: no device gets alerts yet\n",
    status: 1,
  });
}, 60_000);

test("test-alert gives up when the runner is off, and nothing is sent later", async () => {
  const { stdout, stderr, status } = dawnshift("test-alert");
  expect(stderr).toContain("The runner is not answering, so nothing was sent.");
  expect([stdout, status]).toEqual(["", 1]);
  const db = openDb(databasePath(dir), "normal");
  expect(claimCommand(db)).toBeUndefined();
  db.close();
}, 60_000);

const fine: Diagnosis = { name: "Docker", state: "ok", says: "it is running", fix: null };
const broken: Diagnosis = {
  name: "jq",
  state: "failed",
  says: "it is not in /usr/bin",
  fix: "run `brew install jq`",
};
const skipped: Diagnosis = { name: "Tools", state: "skipped", says: "not looked at", fix: null };
const note: Diagnosis = { name: "Power", state: "note", says: "you have to log in", fix: null };

/**
 * Runs `dawnshift doctor` with stand-ins for both programs. `app` is what the app answers with, or
 * false when it is stopped, and `runner` what the runner's checks find, or false.
 */
async function doctor(app: object | false, runner: Diagnosis[] | false) {
  const server = createServer((request, response) => {
    // As the app does it, which refuses each other address.
    const isOwn = request.headers.host === "mini.example.ts.net" && request.url === "/api/health";
    response.writeHead(isOwn ? 200 : 403).end(JSON.stringify(app));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  if (!app) await new Promise((done) => server.close(done));
  const settings = { port, origin: "https://mini.example.ts.net" };
  writeFileSync(join(dir, "settings.json"), JSON.stringify(settings));
  const db = openDb(databasePath(dir), "normal");
  try {
    if (runner) beat(db, "1");
    const ended = start("doctor");
    if (runner) {
      expect(await answerNext(db, { ok: true, result: runner })).toMatchObject({ kind: "doctor" });
    }
    return await ended;
  } finally {
    db.close();
    server.close();
  }
}

const HEALTH = { ok: true, version: "0.0.0+abc", schema: 7 };

test("doctor prints each check, and a note is no failure", async () => {
  const { stdout, stderr, status } = await doctor(HEALTH, [fine, note]);
  for (const line of [/ok +The app: /, /ok +The runner: /, /ok +Docker: it is running/]) {
    expect(stdout).toMatch(line);
  }
  expect(stdout).toMatch(/note +Power: you have to log in/);
  expect(stdout).not.toContain("Fix:");
  expect([stderr, status]).toEqual(["", 0]);
}, 60_000);

test("one failure makes doctor exit 1, and its line is followed by the way to fix it", async () => {
  const { stdout, status } = await doctor(HEALTH, [fine, broken, skipped]);
  expect(stdout).toMatch(/FAILED +jq: it is not in \/usr\/bin\n +Fix: run `brew install jq`\n/);
  expect(stdout).toMatch(/skipped +Tools: not looked at/);
  expect(stdout).toContain("1 check failed.");
  expect(status).toBe(1);
}, 60_000);

test.each<[string, object | false]>([
  ["is stopped", false],
  ["is another program", { hello: "world" }],
])(
  "doctor names the app when it %s, and still shows what the runner found",
  async (_, app) => {
    const { stdout, status } = await doctor(app, [fine]);
    expect(stdout).toMatch(/FAILED +The app: /);
    expect(stdout).toMatch(/Fix: .*just install-service/);
    expect(stdout).toContain(logPath(dir, "app"));
    expect(stdout).toMatch(/ok +The runner: /);
    expect(stdout).toMatch(/ok +Docker: /);
    expect(status).toBe(1);
  },
  60_000,
);

test("doctor names the runner when it is stopped, and says that the rest was not looked at", async () => {
  const { stdout, status } = await doctor(HEALTH, false);
  expect(stdout).toMatch(/ok +The app: /);
  expect(stdout).toMatch(/FAILED +The runner: .*not looked at/);
  expect(stdout).toContain(logPath(dir, "runner"));
  expect(status).toBe(1);
  const db = openDb(databasePath(dir), "normal");
  expect(claimCommand(db)).toBeUndefined();
  db.close();
}, 60_000);

test("doctor says so when the runner dies during the checks", async () => {
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ port: 1 }));
  const db = openDb(databasePath(dir), "normal");
  beat(db, "1");
  const ended = start("doctor");
  await expect.poll(() => claimCommand(db), { timeout: 15_000 }).toMatchObject({ kind: "doctor" });
  // Its last heartbeat is long ago.
  write(db, () => db.prepare("UPDATE runner_status SET beat_at = 1").run());
  expect(await ended).toMatchObject({
    stdout: expect.stringMatching(/FAILED +The runner: .*stopped/),
    status: 1,
  });
  db.close();
}, 60_000);

test("doctor does not say that a runner has stopped when it is only slow", async () => {
  const db = openDb(databasePath(dir), "normal");
  const beats = setInterval(() => beat(db, "1"), 1000);
  const said = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    beat(db, "1");
    const failed = checkUp(db, dir, { port: 1 } as Settings, 500);
    await expect.poll(() => claimCommand(db)).toMatchObject({ kind: "doctor" });
    expect(await failed).toBe(2);
    const text = said.mock.calls.join("\n");
    expect(text).toMatch(/FAILED +The runner: it is running, but .*not finish/);
    expect(text).not.toMatch(/The runner: .*stopped/);
    expect(text).toContain(logPath(dir, "runner"));
    expect(text).toMatch(/Fix: run `dawnshift doctor` again/);
  } finally {
    clearInterval(beats);
    said.mockRestore();
    db.close();
  }
}, 60_000);

test("doctor names the settings file when it cannot be used", () => {
  writeFileSync(join(dir, "settings.json"), "{");
  const { stdout, stderr, status } = dawnshift("doctor");
  expect(stderr).toContain(join(dir, "settings.json"));
  expect(stderr).not.toContain("    at ");
  expect([stdout, status]).toEqual(["", 1]);
});

test.each([
  ["a device that is not there", ["devices", "remove", "12"], "no device 12"],
  ["a device by its name", ["devices", "remove", "iPhone"], "Usage"],
  ["no command", [], "Usage"],
  ["an unknown command", ["dance"], "Usage"],
  ["something after the command", ["pair", "now"], "Usage"],
  ["something after test-alert", ["test-alert", "now"], "Usage"],
  ["something after doctor", ["doctor", "now"], "Usage"],
])("refuses %s and says what is wrong", (_, args, problem) => {
  const { stdout, stderr, status } = dawnshift(...args);
  expect(stderr).toContain(problem);
  expect(stdout).toBe("");
  expect(status).toBe(1);
});

test("doctor says that the runner is on hold after an update that did not finish", async () => {
  writeFileSync(updatePath(dir), "{}");
  const db = openDb(databasePath(dir), "normal");
  beat(db, "1");
  const { stdout, status } = dawnshift("doctor");
  expect(stdout).toMatch(/FAILED +The runner: it is on hold, .*not looked at/);
  expect(stdout).toMatch(/Fix: .*just update/);
  expect(status).toBe(1);
  // It would wait for the end of the hold.
  expect(claimCommand(db)).toBeUndefined();
  db.close();
}, 60_000);

test.each(["devices", "devices remove 1", "pair", "test-alert", "doctor"])(
  "%s leaves the tables of an older version as they are",
  (line) => {
    // While an update is undone, a command of the new version may still be starting.
    const older = MIGRATIONS.slice(0, -1);
    const db = openDb(databasePath(dir), "normal", older);
    const { stderr, status } = dawnshift(...line.split(" "));
    expect(schemaVersion(db)).toBe(older.length);
    db.close();
    expect(stderr).toContain("older version");
    expect(stderr).not.toContain("    at ");
    expect(status).toBe(1);
  },
);
