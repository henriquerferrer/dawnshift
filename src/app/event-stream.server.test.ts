import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { signal } from "../core/changes.ts";
import { type Db, openDb, write } from "../core/db/open.ts";
import { createPairingCode, listDevices, pairDevice, removeDevice } from "../core/devices.ts";
import { beat } from "../core/runner-status.ts";
import { eventStream } from "./event-stream.server.ts";

let dir: string;
let db: Db;
let reader: ReadableStreamDefaultReader<Uint8Array>;
let received: string[];
let closed: boolean;
let device: number;

/** Fake time: the stream's timers and the clock move together. */
beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
  dir = mkdtempSync(join(tmpdir(), "dawnshift-stream-"));
  db = openDb(join(dir, "dawnshift.db"), "normal");
  pairDevice(db, { code: createPairingCode(db), name: "iPhone", address: "" });
  device = listDevices(db)[0]?.id as number;
});

afterEach(async () => {
  await reader.cancel();
  vi.useRealTimers();
  db.close();
  rmSync(dir, { recursive: true });
});

function open(): void {
  reader = eventStream(db, device).getReader();
  received = [];
  closed = false;
  const decoder = new TextDecoder();
  void (async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        closed = true;
        return;
      }
      received.push(decoder.decode(value));
    }
  })();
}

const pass = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1000);
const RUNNER = 'data: {"topic":"runner","id":"1"}\n\n';

test("says something at once, sends each signal, and a keep-alive every 15 seconds", async () => {
  write(db, () => signal(db, "run", "before"));
  open();
  await pass(0);
  expect(received).toEqual([": open\n\n"]);

  write(db, () => signal(db, "run", 3));
  await pass(1);
  expect(received.splice(0)).toEqual([": open\n\n", 'data: {"topic":"run","id":"3"}\n\n']);

  await pass(30);
  expect(received).toEqual([": keep-alive\n\n", ": keep-alive\n\n"]);
});

test("tells the page when the runner goes quiet and when it is back", async () => {
  beat(db, "1");
  open();
  const news = () => received.filter((text) => text === RUNNER).length;
  await pass(29);
  expect(news()).toBe(0);
  await pass(3);
  expect(news()).toBe(1);
  await pass(60);
  expect(news()).toBe(1);
  beat(db, "1");
  await pass(2);
  expect(news()).toBeGreaterThan(1);
});

test("a stream that is closed leaves no timer behind", async () => {
  open();
  await pass(1);
  expect(vi.getTimerCount()).toBeGreaterThan(0);
  await reader.cancel();
  expect(vi.getTimerCount()).toBe(0);
});

test("a stream closes within 5 seconds after its device was removed, with nothing more sent", async () => {
  open();
  await pass(7);
  expect(closed).toBe(false);
  removeDevice(db, device);
  await pass(5);
  expect(closed).toBe(true);
  expect(received).toEqual([": open\n\n"]);
  expect(vi.getTimerCount()).toBe(0);
});

test("a removed device gets none of the signals saved right after", async () => {
  open();
  // Just before the next look at the changes, and well before the device is checked by the clock.
  await pass(1.4);
  removeDevice(db, device);
  write(db, () => {
    signal(db, "run", 1);
    signal(db, "run", 2);
  });
  await pass(0.2);
  expect(closed).toBe(true);
  expect(received).toEqual([": open\n\n"]);
  expect(vi.getTimerCount()).toBe(0);
});

test("a stream for a device that is already gone sends nothing", async () => {
  removeDevice(db, device);
  open();
  await pass(1);
  expect(received).toEqual([]);
  expect(closed).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});
