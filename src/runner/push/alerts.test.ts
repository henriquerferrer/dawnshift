// From what happens to a run to the alerts that go out. The push service is a stand-in here;
// send.test.ts has the real sender.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { removeSubscriptionOf, saveSubscription, subscriptions } from "../../core/alerts.ts";
import { clock } from "../../core/clock.ts";
import { type Alert, Stage } from "../../core/contract.ts";
import { type Db, openDb, write } from "../../core/db/open.ts";
import { createPairingCode, listDevices, pairDevice, removeDevice } from "../../core/devices.ts";
import { answerQuestion, undoAnswer } from "../../core/questions.ts";
import { type Run, readRun } from "../../core/runs.ts";
import { Engine, type Left, type Stages } from "../loop/engine.ts";
import type { Outcome } from "../loop/machine.ts";
import { Alerts, saveAlerts } from "./alerts.ts";

const MINUTE = 60_000;
const LONG = `${"Tea or coffee? ".repeat(8)}And milk?`;

let dir: string;
let db: Db;
let now: number;
let engine: Engine;
let alerts: Alerts;
/** Ends the stage that is under way. */
let end: (outcome: Outcome) => Promise<void>;
/** What the push service got, by the name of the device. */
let sent: { to: string; alert: Alert }[];
/** What it answers. An error may be over later. */
let answers: (to: string) => "sent" | "gone" | Error;
let left: Left;

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

const stages = Object.fromEntries(
  Stage.options.map((stage) => [
    stage,
    () =>
      new Promise<Outcome>((resolve) => {
        end = async (outcome) => {
          resolve(outcome);
          await settle();
          await look();
        };
      }),
  ]),
) as unknown as Stages;

/** What a new runner on the same data folder has. */
function restart(): void {
  engine = new Engine(
    db,
    stages,
    async () => ({
      id: "example",
      features: [
        { id: "F1.1", title: "Hot drinks", group: "ready", reason: null, body: "" },
        { id: "F1.2", title: "Cold drinks", group: "ready", reason: null, body: "" },
      ],
    }),
    async () => {},
    async () => left,
  );
  alerts = new Alerts(db, async ({ endpoint }, alert) => {
    const to = endpoint.replace(/.*\//, "");
    const answer = answers(to);
    if (answer === "sent") sent.push({ to, alert });
    if (answer instanceof Error) throw answer;
    return answer;
  });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dawnshift-push-"));
  db = openDb(join(dir, "test.db"), "normal");
  now = 1_800_000_000_000;
  vi.spyOn(clock, "now").mockImplementation(() => now);
  sent = [];
  answers = () => "sent";
  left = { kind: "closed", number: null };
  restart();
  addDevice("phone");
});

afterEach(() => {
  vi.restoreAllMocks();
  db.close();
  rmSync(dir, { recursive: true });
});

function addDevice(name: string): number {
  pairDevice(db, { code: createPairingCode(db), name, address: "test" });
  const id = listDevices(db).at(-1)?.id as number;
  saveSubscription(db, id, {
    endpoint: `https://web.push.apple.com/${name}`,
    keys: { p256dh: "p", auth: "a" },
  });
  return id;
}

/** What the runner does twice a second. */
async function look(): Promise<void> {
  engine.look();
  alerts.look();
  await settle();
}

async function start(featureId = "F1.1"): Promise<void> {
  await engine.start("example", featureId);
  await settle();
}

const asked = (text = "Tea or coffee?"): Outcome => ({
  kind: "asked",
  toolUseId: "toolu_1",
  question: { text, options: [] },
});
const stuck: Outcome = { kind: "stuck", reason: "the tests cannot run" };
const done: Outcome = { kind: "done" };
const texts = () => sent.map(({ alert }) => [alert.title, alert.body, alert.url]);
const waiting = () => db.prepare("SELECT count(*) FROM alerts").pluck().get();
const status = () => readRun(db, 1)?.run.status;

async function answer(): Promise<void> {
  answerQuestion(db, { id: 1, text: "Tea" });
  now += 10_000;
  await look();
}

test("a run that asks, gets stuck, is retried and merges sends exactly three alerts, in order", async () => {
  await start();
  await end(asked());
  expect(sent).toHaveLength(1);
  await answer();
  await end(stuck);
  expect(sent).toHaveLength(2);
  engine.resume(1, "retry");
  await look();
  for (const outcome of [done, done, done, { kind: "merging" }] as const) await end(outcome);
  expect(sent).toHaveLength(2);
  await end({ kind: "merged" });
  for (let minute = 0; minute < 10; minute++) {
    now += MINUTE;
    await look();
  }
  expect(status()).toBe("merged");
  expect(texts()).toEqual([
    ["F1.1 has a question", "Tea or coffee?", "/waiting"],
    ["F1.1 is stuck", "Hot drinks", "/runs/1"],
    ["F1.1 is finished", "Hot drinks", "/runs/1"],
  ]);
  // A device shows an alert that has the tag of another in its place.
  expect(new Set(sent.map(({ alert }) => alert.tag)).size).toBe(3);
  expect(waiting()).toBe(0);
});

test("review, fixes, a rerun check, usage waits, tries that fail and Stop send none", async () => {
  await start();
  await end({ kind: "usage_limit", resumeAt: now + MINUTE });
  now += MINUTE;
  await look();
  await end({ kind: "failed", reason: "took too long" });
  now += MINUTE;
  await look();
  await end(done);
  await end({ kind: "findings", findings: ["a name is wrong"] });
  for (const outcome of [done, done, done] as const) await end(outcome);
  await end({ kind: "findings", findings: ["a check failed"] });
  await end({ kind: "nothing_to_fix", reason: "the network" });
  await end({ kind: "behind" });
  await end(done);
  expect(readRun(db, 1)?.run).toMatchObject({ stage: "checks", status: "running" });
  engine.stop(1);
  await look();
  expect(status()).toBe("stopped");
  expect(sent).toEqual([]);
  expect(waiting()).toBe(0);
});

test("a run that is stuck on failed tries, or on fixes that do not help, sends one alert", async () => {
  await start();
  for (const wait of [1, 5, 0]) {
    await end({ kind: "failed", reason: "took too long" });
    now += wait * MINUTE;
    await look();
  }
  expect(status()).toBe("stuck");
  expect(texts()).toEqual([["F1.1 is stuck", "Hot drinks", "/runs/1"]]);
});

test("a stopped run that turns out to have merged sends that it is finished", async () => {
  await start();
  for (const outcome of [done, done, done] as const) await end(outcome);
  left = { kind: "merged" };
  engine.stop(1);
  await end({ kind: "failed", reason: "stopped" });
  await look();
  expect(status()).toBe("merged");
  expect(texts()).toEqual([["F1.1 is finished", "Hot drinks", "/runs/1"]]);
});

test("a question is cut to 120 characters, and none of them is cut in half", async () => {
  await start();
  await end(asked(LONG));
  expect(LONG.length).toBeGreaterThan(120);
  expect(sent[0]?.alert.body).toBe(`${LONG.slice(0, 120)}…`);
  await answer();
  await end(asked("🍵".repeat(121)));
  expect(sent[1]?.alert.body).toBe(`${"🍵".repeat(120)}…`);
  answerQuestion(db, { id: 2, text: "Tea" });
  now += 10_000;
  await look();
  await end(asked("x".repeat(120)));
  expect(sent[2]?.alert.body).toBe("x".repeat(120));
});

test("the finished alert has the run's reason, cut to 120 characters", async () => {
  const reason = `The feature's file is not as it was: ${"x".repeat(120)}`;
  await start();
  for (const outcome of [done, done, done] as const) await end(outcome);
  await end({ kind: "merged", reason });
  expect(texts()).toEqual([
    ["F1.1 is finished", `Hot drinks\n${reason.slice(0, 120)}…`, "/runs/1"],
  ]);
});

test("the finished alert of a run that was stuck, retried and merged cleanly has no reason", async () => {
  await start();
  await end(stuck);
  engine.resume(1, "retry");
  await look();
  for (const outcome of [done, done, done, { kind: "merged" }] as const) await end(outcome);
  expect(sent.at(-1)?.alert.body).toBe("Hot drinks");
  expect(JSON.stringify(sent)).not.toContain("the tests cannot run");
});

test("a restart between saving and sending sends once", async () => {
  await start();
  // The runner dies before it looks for alerts to send.
  vi.spyOn(alerts, "look").mockImplementation(() => {});
  await end(asked());
  expect(status()).toBe("waiting_answer");
  expect([sent.length, waiting()]).toEqual([0, 1]);

  restart();
  await look();
  expect(sent).toHaveLength(1);
  restart();
  await look();
  now += 60 * MINUTE;
  await look();
  expect(sent).toHaveLength(1);
});

test("an alert is saved in the write that changes the run, or not at all", async () => {
  await start();
  const run = { ...(readRun(db, 1) as { run: Run }).run, status: "stuck" as const };
  expect(() => saveAlerts(db, run)).toThrow(/readonly/);
  const undone = () =>
    write(db, () => {
      saveAlerts(db, run);
      throw new Error("undone");
    });
  expect(undone).toThrow("undone");
  expect(waiting()).toBe(0);
});

test("a push service that refuses for good removes the subscription, and the others get theirs", async () => {
  addDevice("laptop");
  answers = (to) => (to === "phone" ? "gone" : "sent");
  await start();
  await end(stuck);
  expect(sent.map(({ to }) => to)).toEqual(["laptop"]);
  expect(subscriptions(db).map(({ name }) => name)).toEqual(["laptop"]);
  expect(waiting()).toBe(0);
  const signals = db.prepare("SELECT id FROM changes WHERE topic = 'alerts'").pluck().all();
  expect(signals).toEqual(["1", "2", "1"]);
});

test("a push service that is briefly down is tried again, for the device that missed it alone", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  addDevice("laptop");
  let tries = 0;
  let down = true;
  answers = (to) => {
    if (to !== "phone") return "sent";
    tries++;
    return down ? new Error("the push service answered 503") : "sent";
  };
  await start();
  await end(stuck);
  expect(sent.map(({ to }) => to)).toEqual(["laptop"]);
  await look();
  now += MINUTE - 1;
  await look();
  expect(tries).toBe(1);
  now += 1;
  await look();
  expect(tries).toBe(2);
  down = false;
  restart();
  now += 5 * MINUTE;
  await look();
  await look();
  expect(sent.map(({ to }) => to)).toEqual(["laptop", "phone"]);
  expect(tries).toBe(3);
  expect(waiting()).toBe(0);
});

test("an alert that never gets through is given up after about a day", async () => {
  const complaints = vi.spyOn(console, "error").mockImplementation(() => {});
  let tries = 0;
  answers = () => {
    tries++;
    return new Error("the push service answered 403");
  };
  await start();
  await end(stuck);
  for (let hour = 0; hour < 30; hour++) {
    now += 60 * MINUTE;
    await look();
  }
  expect(tries).toBe(24);
  expect(waiting()).toBe(0);
  expect(subscriptions(db)).toHaveLength(1);
  expect(complaints).toHaveBeenCalledTimes(1);
  expect(complaints.mock.calls[0]?.[0]).toContain("the push service answered 403");
});

test("an answer given before the alert goes out cancels it", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  answers = () => new Error("the push service answered 503");
  await start();
  await end(asked());
  now += 55_000;
  answerQuestion(db, { id: 1, text: "Tea" });
  answers = () => "sent";
  now += 5000;
  alerts.look();
  await settle();
  expect(sent).toEqual([]);
  expect(waiting()).toBe(0);
  // It was seen, or there would be no answer to take back.
  undoAnswer(db, 1);
  await look();
  expect(sent).toEqual([]);
});

test("a run that was stopped or retried before its alert goes out sends none", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  answers = () => new Error("the push service answered 503");
  await start();
  await end(asked());
  engine.stop(1);
  await start("F1.2");
  await end(stuck);
  engine.resume(2, "retry");
  answers = () => "sent";
  now += 5 * MINUTE;
  await look();
  expect(sent).toEqual([]);
  expect(waiting()).toBe(0);
});

test("a device without alerts gets none, nor what happened before it turned them on", async () => {
  const phone = listDevices(db)[0]?.id as number;
  removeSubscriptionOf(db, phone);
  await start();
  await end(stuck);
  addDevice("laptop");
  await look();
  expect(sent).toEqual([]);
  engine.resume(1, "retry");
  await look();
  await end(stuck);
  expect(sent.map(({ to }) => to)).toEqual(["laptop"]);
});

test("a device that is removed while an alert waits for it gets none", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  answers = () => new Error("the push service answered 503");
  await start();
  await end(stuck);
  expect(waiting()).toBe(1);
  removeDevice(db, listDevices(db)[0]?.id as number);
  expect(waiting()).toBe(0);
  answers = () => "sent";
  now += MINUTE;
  await look();
  expect(sent).toEqual([]);
});

test("a slow push service gets one request for an alert, and does not hold up another device", async () => {
  addDevice("laptop");
  let letGo = () => {};
  const asked: string[] = [];
  alerts = new Alerts(db, async ({ endpoint }) => {
    asked.push(endpoint);
    if (endpoint.endsWith("phone")) {
      await new Promise<void>((resolve) => {
        letGo = resolve;
      });
    }
    return "sent";
  });
  await start();
  await end(stuck);
  now += MINUTE;
  await look();
  await look();
  expect(asked.map((endpoint) => endpoint.replace(/.*\//, ""))).toEqual(["phone", "laptop"]);
  expect(waiting()).toBe(1);
  letGo();
  await settle();
  expect(waiting()).toBe(0);
});

test("an alert that finds its address gone goes to the new one that the device has by then", async () => {
  const phone = listDevices(db)[0]?.id as number;
  const move = (name: string) =>
    saveSubscription(db, phone, {
      endpoint: `https://web.push.apple.com/${name}`,
      keys: { p256dh: "p", auth: "a" },
    });
  answers = (to) => {
    if (to !== "phone") return "sent";
    // The owner turns alerts on again while the request is under way.
    move("phone-2");
    return "gone";
  };
  await start();
  await end(stuck);
  expect(sent).toEqual([]);
  now += MINUTE;
  await look();
  expect(sent.map(({ to }) => to)).toEqual(["phone-2"]);
  expect(waiting()).toBe(0);

  move("phone");
  await expect(alerts.sendTest()).rejects.toThrow("phone did not get it: its address has changed");
});

test("a test alert goes to each device, and what went wrong is named", async () => {
  addDevice("laptop");
  expect(await alerts.sendTest()).toEqual({ sent: 2 });
  expect(sent.map(({ to }) => to)).toEqual(["phone", "laptop"]);
  expect(sent[0]?.alert).toMatchObject({ title: "Test alert", url: "/" });
  now += 1;
  await alerts.sendTest();
  expect(sent[2]?.alert.tag).not.toBe(sent[0]?.alert.tag);

  answers = (to) => (to === "phone" ? "gone" : new Error("the push service answered 503"));
  await expect(alerts.sendTest()).rejects.toThrow(
    "phone does not get alerts any more, so turn them on there again\nlaptop did not get it: the push service answered 503",
  );
  expect(subscriptions(db).map(({ name }) => name)).toEqual(["laptop"]);
  removeSubscriptionOf(db, listDevices(db)[1]?.id as number);
  await expect(alerts.sendTest()).rejects.toThrow("no device gets alerts yet");
});
