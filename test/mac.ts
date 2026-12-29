// A home folder and stand-ins for a Mac's programs, for the tests of `install-service`
// and `update`.
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { platform, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

/** A service that the stand-in for launchd has started. */
export type Service = {
  pid: number;
  /** Its launchd file. */
  path: string;
  /** What `settings.json` held when it was started. */
  settings: string;
  /** The services that were there before it. */
  others: string[];
};

/** What Dawnshift's launchd files say, as far as the tests need it. */
export function launchdFileOf(path: string) {
  const text = readFileSync(path, "utf8");
  const plain = (xml: string) =>
    xml.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
  const after = (key: string) => text.split(`<key>${key}</key>`)[1] ?? "";
  const strings = (xml: string) =>
    [...xml.matchAll(/<string>(.*?)<\/string>/gs)].map(([, value]) => plain(value as string));
  const [variables = ""] = after("EnvironmentVariables").split("</dict>");
  const names = [...variables.matchAll(/<key>(.*?)<\/key>/g)].map(([, name]) => name as string);
  const values = strings(variables);
  return {
    label: strings(after("Label"))[0],
    program: strings(after("ProgramArguments").split("</array>")[0] ?? ""),
    env: Object.fromEntries(names.map((name, index) => [name, values[index] ?? ""])),
    cwd: strings(after("WorkingDirectory"))[0] as string,
    log: strings(after("StandardOutPath"))[0] as string,
    errors: strings(after("StandardErrorPath"))[0],
    isKeptAlive: /^\s*<true\/>/.test(after("KeepAlive")),
  };
}

export class Mac {
  readonly root = realpathSync(mkdtempSync(join(tmpdir(), "dawnshift-mac-")));
  readonly home = join(this.root, "home");
  readonly dataDir = join(this.home, ".dawnshift");
  readonly #state = join(this.root, "state");
  readonly #bin = join(this.root, "bin");

  constructor() {
    for (const folder of [this.home, this.#bin, join(this.#state, "services")]) {
      mkdirSync(folder, { recursive: true });
    }
    for (const name of ["pnpm", "just", "docker", "tailscale", "launchctl"]) {
      const script = `#!/bin/sh\nexec '${process.execPath}' '${resolve("test/mac.worker.ts")}' '${this.#state}' ${name} "$@"\n`;
      writeFileSync(join(this.#bin, name), script, { mode: 0o755 });
    }
  }

  /** What a program that the owner starts in a terminal gets to know. */
  get env() {
    const path = [this.#bin, dirname(process.execPath), "/usr/bin", "/bin"].join(":");
    return { HOME: this.home, PATH: path, TERM: "xterm" };
  }

  uninstall(name: string): void {
    rmSync(join(this.#bin, name));
  }

  /** Leaves nobody logged in at the screen. */
  logOut(): void {
    writeFileSync(join(this.#state, "logged-out"), "");
  }

  /** Has Tailscale serve something at its address already. */
  serve(proxy: string): void {
    const Web = { "mini.example.ts.net:443": { Handlers: { "/": { Proxy: proxy } } } };
    writeFileSync(join(this.#state, "served.json"), JSON.stringify({ Web }));
  }

  /** The calls of the stand-ins so far. */
  get calls(): string[] {
    const log = join(this.#state, "log");
    if (!existsSync(log)) return [];
    const lines = readFileSync(log, "utf8").trim().split("\n");
    return lines.map((line) => (JSON.parse(line) as string[]).join(" "));
  }

  get services(): Record<string, Service> {
    const folder = join(this.#state, "services");
    return Object.fromEntries(
      readdirSync(folder).map((name) => [
        name,
        JSON.parse(readFileSync(join(folder, name), "utf8")),
      ]),
    );
  }

  /** Each file in the home folder with its text, by its path there. */
  files(): Map<string, string> {
    const paths = readdirSync(this.home, { recursive: true, encoding: "utf8" }).filter((path) =>
      statSync(join(this.home, path), { throwIfNoEntry: false })?.isFile(),
    );
    return new Map(paths.map((path) => [path, readFileSync(join(this.home, path), "latin1")]));
  }

  /** Runs a command as in a terminal, and types an answer once `prompt` is there. */
  async terminal(cwd: string, command: string, prompt: string, answer: string) {
    // `script` makes the terminal. On a Mac it needs a real pipe to read from, which Node does not
    // give it. The `cat` before it ends when it is told to.
    const how =
      platform() === "darwin"
        ? 'script -q /dev/null /bin/sh -c "$1"'
        : 'script -qec "$1" /dev/null';
    const all = `cat | { ${how}; echo "$2"; }`;
    const ended = "[the terminal is closed]";
    const program = spawn("/bin/sh", ["-c", all, "sh", command, ended], { cwd, env: this.env });
    let output = "";
    let typed = false;
    for (const stream of [program.stdout, program.stderr]) {
      stream.on("data", (chunk) => {
        output += chunk;
        if (output.includes(ended)) program.stdin.end();
        if (typed || !output.includes(prompt)) return;
        typed = true;
        program.stdin.write(`${answer}\n`);
      });
    }
    await once(program, "close");
    return { output, typed };
  }

  /** Runs a program without a terminal. */
  async run(cwd: string, command: string, ...args: string[]) {
    const program = spawn(command, args, { cwd, env: this.env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    for (const stream of [program.stdout, program.stderr]) {
      stream.on("data", (chunk) => {
        output += chunk;
      });
    }
    await once(program, "close");
    return { output, status: program.exitCode };
  }

  remove(): void {
    for (const { pid } of Object.values(this.services)) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        // It has ended.
      }
    }
    rmSync(this.root, { recursive: true, maxRetries: 5, retryDelay: 200 });
  }
}
