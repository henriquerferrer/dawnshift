import { type ChildProcess, fork } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { MIGRATIONS } from "./migrations/index.ts";
import { openDb } from "./open.ts";
import { addCounter, type Reply, type Request } from "./two-processes.worker.ts";

let dir: string;
let workers: ChildProcess[];

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "dawnshift-two-"));
  workers = [1, 2].map(() =>
    fork(new URL("./two-processes.worker.ts", import.meta.url), { execArgv: [] }),
  );
  await Promise.all(workers.map((worker) => once(worker, "message")));
});

afterAll(() => {
  for (const worker of workers) worker.kill();
  rmSync(dir, { recursive: true });
});

/** Sends the same request to both processes at once. */
function both(request: Request): Promise<Reply[]> {
  return Promise.all(
    workers.map(async (worker) => {
      const reply = once(worker, "message");
      worker.send(request);
      return (await reply)[0] as Reply;
    }),
  );
}

test("two processes opening a new database at the same moment both succeed, 40 times", async () => {
  for (let round = 0; round < 40; round++) {
    const replies = await both({ do: "open", path: join(dir, `open-${round}.db`) });
    expect(replies, `round ${round}`).toEqual([
      { ok: true, schema: MIGRATIONS.length, mode: "normal" },
      { ok: true, schema: MIGRATIONS.length, mode: "normal" },
    ]);
  }
}, 60_000);

test("two processes writing at once never see a lock error or lose a write", async () => {
  const path = join(dir, "write.db");
  openDb(path, "normal", [...MIGRATIONS, addCounter]).close();
  expect(await both({ do: "count", path, times: 1000 })).toEqual([{ ok: true }, { ok: true }]);
  const db = openDb(path, "normal", [...MIGRATIONS, addCounter]);
  expect(db.prepare("SELECT n FROM counter").get()).toEqual({ n: 2000 });
  db.close();
}, 60_000);
