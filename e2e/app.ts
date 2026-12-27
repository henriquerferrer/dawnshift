// Starts the built app the way `just start` does, each time on a data folder of its own, and the
// runner beside it for the tests that want one.
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test as base } from "@playwright/test";
import { openDb } from "../src/core/db/open.ts";
import { runnerAlive } from "../src/core/runner-status.ts";
import { databasePath } from "../src/core/settings.ts";

export async function freePort(): Promise<number> {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  server.close();
  await once(server, "close");
  if (address === null || typeof address === "string") throw new Error("no port");
  return address.port;
}

export class App {
  readonly dataDir = mkdtempSync(join(tmpdir(), "dawnshift-e2e-"));
  readonly port: number;
  readonly url: string;
  #process: ChildProcess | undefined;
  #runner: ChildProcess | undefined;

  constructor(port: number) {
    this.port = port;
    this.url = `http://127.0.0.1:${port}`;
    writeFileSync(join(this.dataDir, "settings.json"), JSON.stringify({ port }));
  }

  /** Returns once the app answers. */
  async start(env: Record<string, string> = {}): Promise<void> {
    const app = spawn(process.execPath, [resolve("scripts/start-app.ts")], {
      env: { ...process.env, ...env, DAWNSHIFT_DATA_DIR: this.dataDir },
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.#process = app;
    let output = "";
    for (const stream of [app.stdout, app.stderr]) {
      stream.on("data", (chunk) => {
        output += chunk;
      });
    }
    for (let tries = 0; tries < 100; tries++) {
      if (app.exitCode !== null) break;
      const answered = await fetch(`${this.url}/api/health`).then(
        () => true,
        () => false,
      );
      if (answered) return;
      await new Promise((done) => setTimeout(done, 100));
    }
    throw new Error(`the app does not answer on ${this.url}:\n${output}`);
  }

  /** Returns once the runner's first heartbeat is saved. */
  async startRunner(): Promise<void> {
    const runner = spawn(process.execPath, [resolve("src/runner/main.ts")], {
      env: { ...process.env, DAWNSHIFT_DATA_DIR: this.dataDir },
      stdio: ["ignore", "inherit", "inherit"],
    });
    this.#runner = runner;
    const db = openDb(databasePath(this.dataDir), "normal");
    try {
      for (let tries = 0; tries < 100 && runner.exitCode === null; tries++) {
        if (runnerAlive(db)) return;
        await new Promise((done) => setTimeout(done, 100));
      }
    } finally {
      db.close();
    }
    throw new Error("the runner has no heartbeat");
  }

  /** Kills the app with no chance to clean up. */
  kill(): Promise<void> {
    return kill(this.#process);
  }

  killRunner(): Promise<void> {
    return kill(this.#runner);
  }
}

async function kill(program: ChildProcess | undefined): Promise<void> {
  if (!program || program.exitCode !== null || program.signalCode !== null) return;
  program.kill("SIGKILL");
  await once(program, "exit");
}

export const test = base.extend<{ app: App }>({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright reads the fixtures from this pattern
  app: async ({}, use) => {
    const app = new App(await freePort());
    await use(app);
    await app.kill();
    await app.killRunner();
    rmSync(app.dataDir, { recursive: true });
  },
});
