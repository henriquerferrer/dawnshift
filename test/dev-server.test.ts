// Vite refuses a second dev server for one project, and Vitest runs files side by side, so every test
// that starts one belongs in this file.
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";
import { freePort } from "../e2e/app.ts";
import { openDb } from "../src/core/db/open.ts";
import { runnerAlive } from "../src/core/runner-status.ts";
import { databasePath } from "../src/core/settings.ts";

test("the dev server takes its port from the settings when it inherits PORT, and serves the service worker", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "dawnshift-dev-"));
  const port = await freePort();
  const otherPort = await freePort();
  writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ port }));
  const dev = spawn(resolve("node_modules/.bin/vite"), ["dev"], {
    env: {
      ...process.env,
      NODE_ENV: "development",
      DAWNSHIFT_DATA_DIR: dataDir,
      PORT: String(otherPort),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = once(dev, "exit");
  let output = "";
  for (const stream of [dev.stdout, dev.stderr]) {
    stream.on("data", (chunk) => {
      output += chunk;
    });
  }
  try {
    await expect.poll(() => output, { timeout: 30_000 }).toMatch(/http:\/\/\S+:\d+\//);
    expect(output).toContain(`http://127.0.0.1:${port}/`);
    const worker = await fetch(`http://127.0.0.1:${port}/sw.js`);
    expect(worker.headers.get("Content-Type")).toBe("text/javascript");
    expect(await worker.text()).toContain("showNotification");
  } finally {
    dev.kill();
    await exited;
    rmSync(dataDir, { recursive: true });
  }
}, 60_000);

/** A process and what it started, directly or not. `pnpm exec` can put Vite in a group of its own. */
function family(pid: number): number[] {
  const pairs = execFileSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" })
    .trim()
    .split("\n")
    .map((line) => line.trim().split(/\s+/).map(Number));
  const found = [pid];
  for (const parent of found) {
    found.push(...pairs.filter(([, ppid]) => ppid === parent).map(([child]) => child as number));
  }
  return found;
}

function running(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

test.each([
  { how: "Ctrl-C", signal: "SIGINT", toGroup: true },
  { how: "a SIGTERM to just alone", signal: "SIGTERM", toGroup: false },
] as const)(
  "just dev starts the app and the runner, and $how ends both",
  async (end) => {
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
    const pid = dev.pid as number;
    let started: number[] = [];
    try {
      const health = () =>
        fetch(`http://127.0.0.1:${port}/api/health`).then(
          ({ status }) => status,
          () => 0,
        );
      await expect.poll(health, { timeout: 30_000, interval: 200 }).toBe(200);
      await expect.poll(() => runnerAlive(db), { timeout: 10_000 }).toBe(true);
      started = family(pid);
      process.kill(end.toGroup ? -pid : pid, end.signal);
      await exited;
      await expect.poll(() => started.filter(running), { timeout: 10_000 }).toEqual([]);
      expect(await health()).toBe(0);
    } finally {
      if (running(pid)) started = family(pid);
      for (const left of started.filter(running)) process.kill(left, "SIGKILL");
      db.close();
      rmSync(dir, { recursive: true });
    }
  },
  60_000,
);
