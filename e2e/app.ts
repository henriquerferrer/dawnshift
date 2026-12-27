// Starts the built app the way `just start` does, each time on a data folder of its own.
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test as base } from "@playwright/test";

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

  /** Kills the app with no chance to clean up. */
  async kill(): Promise<void> {
    const app = this.#process;
    if (!app || app.exitCode !== null || app.signalCode !== null) return;
    app.kill("SIGKILL");
    await once(app, "exit");
  }
}

export const test = base.extend<{ app: App }>({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright reads the fixtures from this pattern
  app: async ({}, use) => {
    const app = new App(await freePort());
    await use(app);
    await app.kill();
    rmSync(app.dataDir, { recursive: true });
  },
});
