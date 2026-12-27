import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { signal, watchChanges } from "./changes.ts";
import { clock } from "./clock.ts";
import { type Db, openDb, write } from "./db/open.ts";
import { Worker } from "./two-processes.ts";

let dir: string;
let path: string;
let db: Db;
const workers: Worker[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dawnshift-changes-"));
  path = join(dir, "dawnshift.db");
  db = openDb(path, "normal");
});

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(workers.splice(0).map((worker) => worker.stop()));
  db.close();
  rmSync(dir, { recursive: true });
});

async function start(): Promise<Worker> {
  const worker = await Worker.start(path);
  workers.push(worker);
  return worker;
}

test("a change reaches the other process and the watcher's own within a second", async () => {
  const [one, two] = [await start(), await start()];
  for (let round = 1; round <= 3; round++) {
    const saved = await one.ask({ do: "signal", topic: "run", id: String(round) });
    expect(saved.done).toBe("saved");
    for (const watcher of [one, two]) {
      await expect.poll(() => watcher.heard.length, { timeout: 10_000 }).toBe(round);
      expect(watcher.heard.at(-1)?.heard).toEqual({ topic: "run", id: String(round) });
      expect((watcher.heard.at(-1)?.at ?? 0) - saved.at).toBeLessThan(1000);
    }
  }
}, 20_000);

test("a transaction that rolls back signals nothing", async () => {
  const [one, two] = [await start(), await start()];
  const failed = await one.ask({ do: "signal", topic: "run", id: "undone", fail: true });
  expect(failed.done).toBe("no");
  // The later change shows that both were listening.
  await one.ask({ do: "signal", topic: "run", id: "kept" });
  for (const watcher of [one, two]) {
    await expect.poll(() => watcher.heard.length, { timeout: 10_000 }).toBeGreaterThan(0);
    expect(watcher.heard.map(({ heard }) => heard.id)).toEqual(["kept"]);
  }
}, 20_000);

test("a signal belongs to a write", () => {
  expect(() => signal(db, "run", 1)).toThrow(/readonly/);
});

test("rows older than an hour are removed, and a watcher still hears what follows", async () => {
  const now = Date.now();
  const time = vi.spyOn(clock, "now").mockReturnValue(now);
  write(db, () => signal(db, "run", "old"));
  time.mockReturnValue(now + 30 * 60_000);
  write(db, () => signal(db, "run", "recent"));

  const heard: string[] = [];
  const stop = watchChanges(db, ({ id }) => heard.push(id));
  time.mockReturnValue(now + 61 * 60_000);
  write(db, () => signal(db, "run", "new"));
  expect(db.prepare("SELECT id FROM changes ORDER BY seq").pluck().all()).toEqual([
    "recent",
    "new",
  ]);
  await expect.poll(() => heard, { timeout: 10_000 }).toEqual(["new"]);
  stop();
}, 20_000);

test("a watcher that is stopped hears nothing more", async () => {
  const heard: string[] = [];
  const stop = watchChanges(db, ({ id }) => heard.push(id));
  write(db, () => signal(db, "run", 1));
  await expect.poll(() => heard, { timeout: 10_000 }).toEqual(["1"]);
  stop();
  write(db, () => signal(db, "run", 2));
  await new Promise((done) => setTimeout(done, 1200));
  expect(heard).toEqual(["1"]);
}, 20_000);
