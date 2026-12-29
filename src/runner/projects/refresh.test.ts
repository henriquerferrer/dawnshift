import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { renameSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { clock } from "../../core/clock.ts";
import { readAnswer, sendCommand } from "../../core/commands.ts";
import { type Db, openDb } from "../../core/db/open.ts";
import { readFeatures } from "../../core/features.ts";
import { databasePath } from "../../core/settings.ts";
import { withFreshCheckout } from "./checkout.ts";
import { Fixture, item } from "./fixture.ts";
import { keepFresh, refresh } from "./refresh.ts";

const PATIENCE = 15_000;
let fixture: Fixture;
let db: Db;
let runner: ChildProcess | undefined;

beforeEach(() => {
  fixture = new Fixture();
  db = openDb(databasePath(fixture.dir), "normal");
});

afterEach(async () => {
  vi.useRealTimers();
  if (runner) {
    runner.kill("SIGKILL");
    await once(runner, "exit");
  }
  runner = undefined;
  db.close();
  fixture.remove();
});

const signals = () => db.prepare("SELECT count(*) FROM changes WHERE topic = 'project'").pluck();
const ids = () => readFeatures(db, "example")?.features?.map(({ id }) => id);

test("a refresh signals when the list changes, and when it fails, fails otherwise or works again", async () => {
  fixture.commit(item("F1.1"));
  await refresh(db, fixture.dir);
  expect(signals().get()).toBe(1);
  await refresh(db, fixture.dir);
  expect(signals().get(), "nothing changed").toBe(1);
  fixture.commit(item("F1.2"));
  await refresh(db, fixture.dir);
  expect(signals().get(), "a new feature").toBe(2);

  const away = join(fixture.root, "away");
  renameSync(fixture.origin, away);
  for (const time of ["first", "second"]) {
    await expect(refresh(db, fixture.dir), time).rejects.toThrow("git fetch: ");
    expect(signals().get(), `${time} failure`).toBe(3);
  }
  expect(readFeatures(db, "example")).toMatchObject({
    features: [{ id: "F1.1" }, { id: "F1.2" }],
    readAt: expect.any(Number),
    reason: expect.stringContaining("git fetch: "),
  });
  fixture.describe({ defaultBranch: "gone" });
  renameSync(away, fixture.origin);
  await expect(refresh(db, fixture.dir)).rejects.toThrow("gone");
  expect(signals().get(), "another reason").toBe(4);
  fixture.describe({});
  await refresh(db, fixture.dir);
  expect(signals().get(), "it works again").toBe(5);
  expect(readFeatures(db, "example")?.reason).toBeNull();
}, 60_000);

test("a list is as old as the start of its read, which may miss what came later", async () => {
  fixture.commit(item("F1.1"));
  let now = 1000;
  const spy = vi.spyOn(clock, "now").mockImplementation(() => now);
  const reading = refresh(db, fixture.dir);
  now = 2000;
  await reading;
  spy.mockRestore();
  expect(readFeatures(db, "example")?.readAt).toBe(1000);
});

test("reads the list at once and then every 10 minutes", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  // A read that has begun is over after one more turn. `vi.waitFor` would move the clock.
  const readsAreOver = () => withFreshCheckout(fixture.project, () => {});
  fixture.commit(item("F1.1"));
  const stop = keepFresh(db, fixture.dir);
  await readsAreOver();
  expect(ids()).toEqual(["F1.1"]);
  fixture.commit(item("F1.2"));
  vi.advanceTimersByTime(10 * 60_000 - 1);
  await readsAreOver();
  expect(ids(), "too early").toEqual(["F1.1"]);
  vi.advanceTimersByTime(1);
  await readsAreOver();
  expect(ids()).toEqual(["F1.1", "F1.2"]);
  stop();
}, 60_000);

test("the runner reads the list when it starts and on a refresh command", async () => {
  fixture.commit(item("F1.1"));
  runner = spawn(process.execPath, [resolve("src/runner/main.ts")], {
    env: { ...process.env, DAWNSHIFT_DATA_DIR: fixture.dir },
    stdio: "ignore",
  });
  await expect.poll(ids, { timeout: PATIENCE }).toEqual(["F1.1"]);

  fixture.commit(item("F1.2"));
  const works = sendCommand(db, "refresh");
  await expect
    .poll(() => readAnswer(db, works), { timeout: PATIENCE })
    .toEqual({
      ok: true,
      result: null,
    });
  expect(ids()).toEqual(["F1.1", "F1.2"]);

  renameSync(fixture.origin, join(fixture.root, "away"));
  const fails = sendCommand(db, "refresh");
  await expect
    .poll(() => readAnswer(db, fails), { timeout: PATIENCE })
    .toEqual({
      ok: false,
      reason: expect.stringContaining("git fetch: "),
    });
  expect(ids()).toEqual(["F1.1", "F1.2"]);
}, 60_000);
