// Starts the built app the way `just start` does, each time on a data folder of its own, and the
// runner beside it for the tests that want one.
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test as base } from "@playwright/test";
import { COOKIE_OPTIONS, DEVICE_COOKIE } from "../src/app/auth/cookie.ts";
import { openDb } from "../src/core/db/open.ts";
import { runnerAlive } from "../src/core/runner-status.ts";
import { databasePath } from "../src/core/settings.ts";
import { pairedDevice } from "./seed.ts";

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
  /** What the app has written to its output since it was started. */
  output = "";
  readonly #root: string;
  #origin: string;
  #process: ChildProcess | undefined;
  #runner: ChildProcess | undefined;

  /** `root` is the project whose built app this is. */
  constructor(port: number, root = resolve(".")) {
    this.port = port;
    this.#root = root;
    this.url = `http://127.0.0.1:${port}`;
    this.#origin = this.url;
    this.setOrigin(this.url);
  }

  /** The address that the app takes to be its own from its next start. */
  setOrigin(origin: string): void {
    this.#origin = origin;
    const settings = { port: this.port, origin };
    writeFileSync(join(this.dataDir, "settings.json"), JSON.stringify(settings));
  }

  /** Whether the app answers, asked by the address in its settings. */
  #answers(): Promise<boolean> {
    return new Promise((done) => {
      const headers = { Host: new URL(this.#origin).host };
      request(`${this.url}/api/health`, { headers }, (response) => {
        response.resume();
        done(response.statusCode === 200);
      })
        .on("error", () => done(false))
        .end();
    });
  }

  /** Returns once the app answers. */
  async start(env: Record<string, string> = {}): Promise<void> {
    const app = spawn(process.execPath, [join(this.#root, "scripts/start-app.ts")], {
      env: { ...process.env, ...env, DAWNSHIFT_DATA_DIR: this.dataDir },
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.#process = app;
    this.output = "";
    for (const stream of [app.stdout, app.stderr]) {
      stream.on("data", (chunk) => {
        this.output += chunk;
      });
    }
    for (let tries = 0; tries < 100; tries++) {
      if (app.exitCode !== null) break;
      if (await this.#answers()) return;
      await new Promise((done) => setTimeout(done, 100));
    }
    throw new Error(`the app does not answer on ${this.url}:\n${this.output}`);
  }

  /** Returns once the runner's first heartbeat is saved. `program` is the runner, or a stand-in. */
  async startRunner(program = "src/runner/main.ts"): Promise<void> {
    const runner = spawn(process.execPath, [resolve(program)], {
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

/** What the browser of a paired device sends. */
export const deviceCookie = (token: string) => ({
  name: DEVICE_COOKIE,
  value: token,
  domain: "127.0.0.1",
  path: COOKIE_OPTIONS.path,
  httpOnly: COOKIE_OPTIONS.httpOnly,
  secure: COOKIE_OPTIONS.secure,
  sameSite: "Lax" as const,
});

export const test = base.extend<{ app: App; paired: boolean }>({
  /** Whether the browser belongs to a paired device. */
  paired: [true, { option: true }],
  context: async ({ context, app, paired }, use) => {
    if (paired) await context.addCookies([deviceCookie(pairedDevice(app.dataDir))]);
    await use(context);
  },
  // biome-ignore lint/correctness/noEmptyPattern: Playwright reads the fixtures from this pattern
  app: async ({}, use) => {
    const app = new App(await freePort());
    await use(app);
    await app.kill();
    await app.killRunner();
    rmSync(app.dataDir, { recursive: true });
  },
});
