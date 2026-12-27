import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { freePort } from "../e2e/app.ts";
import { openDb } from "../src/core/db/open.ts";
import { runnerAlive } from "../src/core/runner-status.ts";
import { databasePath } from "../src/core/settings.ts";

test("just dev starts the app and the runner, and Ctrl-C ends both", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dawnshift-just-dev-"));
  const port = await freePort();
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ port }));
  const db = openDb(databasePath(dir), "normal");
  // A process group of its own, which is what a terminal sends Ctrl-C to.
  const dev = spawn("just", ["dev"], {
    env: { ...process.env, NODE_ENV: "development", DAWNSHIFT_DATA_DIR: dir },
    // Vite stops when its input ends, so the input stays open.
    stdio: ["pipe", "ignore", "ignore"],
    detached: true,
  });
  const exited = once(dev, "exit");
  const group = -(dev.pid as number);
  const running = () => {
    try {
      return process.kill(group, 0);
    } catch {
      return false;
    }
  };
  try {
    const health = () =>
      fetch(`http://127.0.0.1:${port}/api/health`).then(
        ({ status }) => status,
        () => 0,
      );
    await expect.poll(health, { timeout: 30_000, interval: 200 }).toBe(200);
    await expect.poll(() => runnerAlive(db), { timeout: 10_000 }).toBe(true);
    process.kill(group, "SIGINT");
    await exited;
    await expect.poll(running, { timeout: 10_000 }).toBe(false);
  } finally {
    if (running()) process.kill(group, "SIGKILL");
    db.close();
    rmSync(dir, { recursive: true });
  }
}, 60_000);
