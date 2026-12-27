import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { clock } from "./clock.ts";
import { type Db, openDb } from "./db/open.ts";
import {
  createPairingCode,
  isPaired,
  listDevices,
  pairDevice,
  pairedDevice,
  removeDevice,
} from "./devices.ts";

const MINUTE = 60_000;
let dir: string;
let db: Db;
let now: number;

beforeEach(() => {
  now = 1_800_000_000_000;
  vi.spyOn(clock, "now").mockImplementation(() => now);
  dir = mkdtempSync(join(tmpdir(), "dawnshift-devices-"));
  db = openDb(join(dir, "dawnshift.db"), "normal");
});

afterEach(() => {
  vi.restoreAllMocks();
  db.close();
  rmSync(dir, { recursive: true });
});

const PHONE = "100.64.0.1";
const STRANGER = "100.64.0.9";
const enter = (code: string, address = PHONE) => pairDevice(db, { code, name: "iPhone", address });

/** Pairs a device and returns its token. */
function paired(name = "iPhone"): string {
  const result = pairDevice(db, { code: createPairingCode(db), name, address: PHONE });
  if (!result.ok) throw new Error(result.reason);
  return result.token;
}

test("a code has 8 characters that are hard to mix up, and is another one each time", () => {
  const codes = Array.from({ length: 200 }, () => createPairingCode(db));
  for (const code of codes) expect(code).toMatch(/^[A-HJKMNP-TV-Z2-9]{8}$/);
  expect(new Set(codes).size).toBe(200);
});

test("the right code pairs the device, whose token is then known", () => {
  const token = paired("My iPhone");
  const device = pairedDevice(db, token);
  expect(listDevices(db)).toEqual([{ id: device, name: "My iPhone", pairedAt: now }]);
  expect(pairedDevice(db, `${token}x`)).toBeUndefined();
  expect(pairedDevice(db, "")).toBeUndefined();
});

test("a code can be typed in small letters and with spaces", () => {
  const code = createPairingCode(db).toLowerCase();
  expect(enter(` ${code.slice(0, 4)} ${code.slice(4)} `)).toMatchObject({ ok: true });
});

test("a used, a wrong and a 10-minute-old code get the same answer", () => {
  const used = createPairingCode(db);
  expect(enter(used)).toMatchObject({ ok: true });
  const old = createPairingCode(db);
  now += 10 * MINUTE;
  const answers = [enter(used), enter("WRONGWRN"), enter(old), enter("")];
  for (const answer of answers) expect(answer).toEqual({ ok: false, reason: "wrong_code" });
  expect(listDevices(db)).toHaveLength(1);
});

test("a code works until its 10 minutes are over, also when there is a newer one", () => {
  const code = createPairingCode(db);
  now += 10 * MINUTE - 1;
  createPairingCode(db);
  expect(enter(code)).toMatchObject({ ok: true });
});

test("after 5 wrong tries in a minute an address is refused, and another one is not", () => {
  const code = createPairingCode(db);
  for (let tries = 0; tries < 5; tries++) {
    expect(enter("WRONGWRN", STRANGER)).toEqual({ ok: false, reason: "wrong_code" });
    now += 1000;
  }
  expect(enter("WRONGWRN", STRANGER)).toEqual({ ok: false, reason: "too_many_tries" });
  expect(enter(code, STRANGER)).toEqual({ ok: false, reason: "too_many_tries" });
  expect(enter(code, PHONE)).toMatchObject({ ok: true });
});

test("an address may try again a minute after its first wrong try, however often it was refused", () => {
  const code = createPairingCode(db);
  for (let tries = 0; tries < 5; tries++) enter("WRONGWRN");
  for (let second = 1; second < 60; second++) {
    now += 1000;
    expect(enter(code)).toEqual({ ok: false, reason: "too_many_tries" });
  }
  now += 1000;
  expect(enter(code)).toMatchObject({ ok: true });
});

test("a removed device is not known any more, and its number is not used again", () => {
  const token = paired();
  const id = pairedDevice(db, token) as number;
  expect(isPaired(db, id)).toBe(true);
  expect(removeDevice(db, id)).toBe("iPhone");
  expect(isPaired(db, id)).toBe(false);
  expect(pairedDevice(db, token)).toBeUndefined();
  expect(removeDevice(db, id)).toBeUndefined();
  paired();
  expect(listDevices(db).map((device) => device.id)).not.toContain(id);
});
