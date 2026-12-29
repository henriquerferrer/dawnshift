import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
  isPushService,
  publicKey,
  removeSubscription,
  removeSubscriptionOf,
  savePublicKey,
  saveSubscription,
  subscriptionOf,
  subscriptions,
} from "./alerts.ts";
import { AlertSubscription } from "./contract.ts";
import { type Db, openDb } from "./db/open.ts";
import { createPairingCode, listDevices, pairDevice, removeDevice } from "./devices.ts";

let dir: string;
let db: Db;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dawnshift-alerts-"));
  db = openDb(join(dir, "test.db"), "normal");
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true });
});

/** Pairs a device and returns its number. */
function pair(name: string): number {
  pairDevice(db, { code: createPairingCode(db), name, address: "test" });
  return listDevices(db).at(-1)?.id as number;
}

const subscription = (name: string): AlertSubscription => ({
  endpoint: `https://web.push.apple.com/${name}`,
  keys: { p256dh: `B${"a".repeat(86)}`, auth: "b".repeat(22) },
});

const signals = () =>
  db.prepare("SELECT topic, id FROM changes ORDER BY seq").all() as { topic: string; id: string }[];

test("a subscription is saved for its device, and each one added or removed is signalled", () => {
  const [phone, laptop] = [pair("iPhone"), pair("Laptop")];
  saveSubscription(db, phone, subscription("one"));
  saveSubscription(db, laptop, subscription("two"));
  expect(subscriptions(db)).toEqual([
    { id: 1, name: "iPhone", ...subscription("one") },
    { id: 2, name: "Laptop", ...subscription("two") },
  ]);
  expect(subscriptionOf(db, laptop)).toMatchObject({ id: 2 });
  removeSubscriptionOf(db, phone);
  expect(subscriptionOf(db, phone)).toBeUndefined();
  removeSubscription(db, 2, subscription("two").endpoint);
  expect(subscriptions(db)).toEqual([]);
  expect(signals()).toEqual(["1", "2", "1", "2"].map((id) => ({ topic: "alerts", id })));

  removeSubscriptionOf(db, phone);
  removeSubscription(db, 2, subscription("two").endpoint);
  expect(signals()).toHaveLength(4);
});

test("a device has one subscription, and a browser that was paired anew does not get two", () => {
  const [old, anew] = [pair("iPhone"), pair("iPhone again")];
  saveSubscription(db, old, subscription("one"));
  saveSubscription(db, old, subscription("two"));
  expect(subscriptions(db)).toMatchObject([{ id: 1, endpoint: subscription("two").endpoint }]);
  saveSubscription(db, anew, subscription("two"));
  expect(subscriptions(db)).toMatchObject([{ name: "iPhone again" }]);
  const id = subscriptionOf(db, anew)?.id;
  expect(id).not.toBe(1);
  expect(signals().map(({ id }) => id)).toEqual(["1", "1", "1", String(id)]);
});

test("a subscription that was replaced in the meantime is not removed for the old one", () => {
  const phone = pair("iPhone");
  saveSubscription(db, phone, subscription("one"));
  saveSubscription(db, phone, subscription("two"));
  removeSubscription(db, 1, subscription("one").endpoint);
  expect(subscriptions(db)).toHaveLength(1);
});

test("removing a paired device removes its subscription, and signals that", () => {
  const [phone, laptop] = [pair("iPhone"), pair("Laptop")];
  saveSubscription(db, phone, subscription("one"));
  saveSubscription(db, laptop, subscription("two"));
  expect(removeDevice(db, phone)).toBe("iPhone");
  expect(subscriptions(db)).toMatchObject([{ name: "Laptop" }]);
  expect(signals().at(-1)).toEqual({ topic: "alerts", id: "1" });
  expect(signals()).toHaveLength(3);
});

test("a new key removes the subscriptions made with the one before, and the same key does not", () => {
  expect(publicKey(db)).toBeUndefined();
  savePublicKey(db, "first");
  expect(publicKey(db)).toBe("first");
  saveSubscription(db, pair("iPhone"), subscription("one"));
  const before = signals().length;
  savePublicKey(db, "first");
  expect(subscriptions(db)).toHaveLength(1);
  expect(signals()).toHaveLength(before);
  savePublicKey(db, "second");
  expect(publicKey(db)).toBe("second");
  expect(subscriptions(db)).toEqual([]);
  expect(signals().slice(before)).toContainEqual({ topic: "alerts", id: "1" });
});

test.each([
  ["https://web.push.apple.com/QGu", true],
  ["https://fcm.googleapis.com/fcm/send/abc:def", true],
  ["https://updates.push.services.mozilla.com/wpush/v2/abc", true],
  ["https://db5p.notify.windows.com/w/?token=abc", true],
  ["http://web.push.apple.com/QGu", false],
  ["https://web.push.apple.com:8443/QGu", false],
  ["https://push.apple.com.evil.example/QGu", false],
  ["https://evilpush.apple.com.example/QGu", false],
  ["https://127.0.0.1/QGu", false],
  ["https://mini.example.ts.net/QGu", false],
  ["nonsense", false],
])("%s is the address of a browser's push service: %s", (endpoint, expected) => {
  expect(isPushService(endpoint)).toBe(expected);
});

test("what is no subscription is refused", () => {
  const good = subscription("one");
  expect(AlertSubscription.parse({ ...good, expirationTime: null })).toEqual(good);
  for (const bad of [
    { ...good, endpoint: "http://web.push.apple.com/one" },
    { ...good, endpoint: `https://web.push.apple.com/${"x".repeat(2000)}` },
    { ...good, keys: { ...good.keys, auth: "short" } },
    { ...good, keys: { ...good.keys, p256dh: "a".repeat(87) } },
    { endpoint: good.endpoint },
  ]) {
    expect(AlertSubscription.safeParse(bad).success).toBe(false);
  }
});
