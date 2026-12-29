// Starts a demo the way `just demo` does, of an app that is built already. The demo gets a folder for temporary
// files, a home folder and a PATH of its own, so that a test can see what it touches.
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";

/** Programs that a demo must not run. */
const PROGRAMS = ["git", "gh", "docker", "claude", "ssh", "curl", "jq", "bash"];

export class Demo {
  readonly #root = realpathSync(mkdtempSync(join(tmpdir(), "dawnshift-demo-test-")));
  readonly home = join(this.#root, "home");
  /** Where the demo makes its folders. */
  readonly temporary = join(this.#root, "tmp");
  readonly #bin = join(this.#root, "bin");
  readonly #log = join(this.#root, "log");
  output = "";
  #process: ChildProcess | undefined;

  /**
   * `address` is what Tailscale says is this computer's. Without it, Tailscale is not connected.
   * Each of `programs` does nothing but fail.
   */
  constructor(address?: string, programs = PROGRAMS) {
    for (const folder of [this.home, this.temporary, this.#bin]) mkdirSync(folder);
    for (const name of programs) this.#standIn(name, "exit 1");
    this.#standIn("tailscale", address ? `echo ${address}` : "exit 1");
  }

  #standIn(name: string, then: string): void {
    const script = `#!/bin/sh\necho "${name} $*" >> '${this.#log}'\n${then}\n`;
    writeFileSync(join(this.#bin, name), script, { mode: 0o755 });
  }

  /** The programs that it has run, with what they were asked. */
  get calls(): string[] {
    return existsSync(this.#log) ? readFileSync(this.#log, "utf8").trim().split("\n") : [];
  }

  /** The folders that it has made. */
  get folders(): string[] {
    return readdirSync(this.temporary).map((name) => join(this.temporary, name));
  }

  get dataDir(): string {
    const found = this.folders.find((folder) => existsSync(join(folder, "settings.json")));
    if (!found) throw new Error("the demo has no data folder");
    return found;
  }

  get env(): NodeJS.ProcessEnv {
    return {
      ...process.env,
      HOME: this.home,
      TMPDIR: this.temporary,
      PATH: `${this.#bin}${delimiter}${process.env.PATH}`,
      // It logs less when it finds itself in a test.
      NODE_ENV: "production",
      TEST: "",
    };
  }

  /**
   * Returns the address that it prints. `root` is the project whose built app it shows, and
   * `command` what starts it.
   */
  async start(
    root = resolve("."),
    env: NodeJS.ProcessEnv = {},
    command: [string, ...string[]] = [
      process.execPath,
      join(root, "scripts/demo.ts"),
      `--built=${join(root, ".output")}`,
    ],
  ): Promise<string> {
    const [program, ...args] = command;
    const demo = spawn(program, args, {
      cwd: root,
      env: { ...this.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.#process = demo;
    for (const stream of [demo.stdout, demo.stderr]) {
      stream.on("data", (chunk) => {
        this.output += chunk;
      });
    }
    for (let tries = 0; tries < 300 && demo.exitCode === null; tries++) {
      const address = /http:\/\/\S+/.exec(this.output)?.[0];
      if (address) return address;
      await new Promise((done) => setTimeout(done, 100));
    }
    throw new Error(`the demo did not start:\n${this.output}`);
  }

  /** Ends it, as Ctrl-C does with the default. Returns its exit code. */
  async stop(how: NodeJS.Signals = "SIGINT"): Promise<number | null> {
    const demo = this.#process;
    if (!demo) return null;
    if (demo.exitCode === null && demo.signalCode === null) {
      demo.kill(how);
      await once(demo, "exit");
    }
    return demo.exitCode;
  }

  async remove(): Promise<void> {
    // `just` hands this one on to the demo.
    await this.stop("SIGTERM");
    rmSync(this.#root, { recursive: true, maxRetries: 5, retryDelay: 200 });
  }
}
