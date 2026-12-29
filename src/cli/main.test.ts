import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { saveSubscription, subscriptions } from "../core/alerts.ts";
import { answerCommand, claimCommand } from "../core/commands.ts";
import type { CommandAnswer } from "../core/contract.ts";
import { type Db, openDb } from "../core/db/open.ts";
import { listDevices, pairDevice } from "../core/devices.ts";
import { databasePath } from "../core/settings.ts";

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

/** Runs `dawnshift test-alert` with a stand-in for the runner that gives this answer. */
async function testAlert(answer: CommandAnswer) {
  const db: Db = openDb(databasePath(dir), "normal");
  const command = spawn(process.execPath, [resolve("src/cli/main.ts"), "test-alert"], {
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
  const ended = once(command, "close");
  await expect
    .poll(
      () => {
        const claimed = claimCommand(db);
        if (claimed) answerCommand(db, claimed.id, answer);
        return claimed;
      },
      { timeout: 15_000 },
    )
    .toMatchObject({ kind: "test_alert", payload: null });
  await ended;
  db.close();
  return { stdout, stderr, status: command.exitCode };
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

test.each([
  ["a device that is not there", ["devices", "remove", "12"], "no device 12"],
  ["a device by its name", ["devices", "remove", "iPhone"], "Usage"],
  ["no command", [], "Usage"],
  ["an unknown command", ["dance"], "Usage"],
  ["something after the command", ["pair", "now"], "Usage"],
  ["something after test-alert", ["test-alert", "now"], "Usage"],
])("refuses %s and says what is wrong", (_, args, problem) => {
  const { stdout, stderr, status } = dawnshift(...args);
  expect(stderr).toContain(problem);
  expect(stdout).toBe("");
  expect(status).toBe(1);
});
