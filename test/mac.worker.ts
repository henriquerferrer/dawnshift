// Stands in for the programs of a Mac that `install-service` and `update` call. It keeps what it
// knows in the folder that its first argument names, and adds each call to the log there. As
// launchd, it starts real processes from the files that it is given, each in a process group of its own.
import { spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { linkPackages } from "./build.ts";
import { launchdFileOf, type Service } from "./mac.ts";

const [state, program, ...args] = process.argv.slice(2) as [string, string, ...string[]];
appendFileSync(join(state, "log"), `${JSON.stringify([program, ...args])}\n`);

function end(status: number, said = ""): never {
  if (said) console.error(said);
  process.exit(status);
}

if (program === "pnpm") {
  if (!existsSync("node_modules")) linkPackages(process.cwd());
} else if (program === "just" && args[0] === "build") {
  if (!existsSync(".output")) {
    const env = { ...process.env, NODE_ENV: "production" };
    end(spawnSync("node_modules/.bin/vite", ["build"], { env, stdio: "inherit" }).status ?? 1);
  }
} else if (program === "tailscale") tailscale();
else if (program === "launchctl") launchctl();

function tailscale(): void {
  const served = join(state, "served.json");
  if (args.join(" ") === "serve status --json") {
    console.log(existsSync(served) ? readFileSync(served, "utf8") : "{}");
  } else if (args[0] === "serve" && args[1] === "--bg" && args.length === 3) {
    const Handlers = { "/": { Proxy: `http://127.0.0.1:${args[2]}` } };
    const Web = { "mini.example.ts.net:443": { Handlers } };
    writeFileSync(served, JSON.stringify({ TCP: { 443: { HTTPS: true } }, Web }));
    console.log("Available within your tailnet");
  } else end(1, "unknown command");
}

function launchctl(): void {
  const [command, ...rest] = args;
  const domain = `gui/${process.getuid?.()}`;
  const label = basename(rest.at(-1) ?? "", ".plist");
  const file = join(state, "services", label);
  const isLoggedIn = !existsSync(join(state, "logged-out"));
  if (!isLoggedIn || !rest.some((arg) => arg.startsWith(domain)))
    end(1, "Domain does not support this");
  if (command === "enable" || args.join(" ") === `print ${domain}`) return;
  if (command === "bootstrap") {
    if (existsSync(file)) end(5, "Bootstrap failed: 5: Input/output error");
    start(file, rest[1] as string);
    return;
  }
  if (!existsSync(file)) end(113, `Could not find service "${label}"`);
  if (command === "print") return;
  const { pid, path } = JSON.parse(readFileSync(file, "utf8")) as Service;
  try {
    // Whatever is left in the group goes with the program.
    process.kill(-pid, "SIGKILL");
    // Throws once it is gone, and with it what it held.
    for (let i = 0; i < 100; i++) {
      process.kill(pid, 0);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  } catch {
    // It has ended.
  }
  if (command === "bootout") rmSync(file);
  else if (command === "kickstart" && rest[0] === "-k") start(file, path);
  else end(1, "unknown command");
}

function start(file: string, path: string): void {
  const { program, env, cwd, log } = launchdFileOf(path);
  const [command, ...args] = program;
  const output = openSync(log, "a");
  const child = spawn(command as string, args, {
    cwd,
    detached: true,
    env: {
      HOME: process.env.HOME,
      // The real Docker is not part of these tests.
      DOCKER_HOST: "unix:///nowhere.sock",
      ...env,
    },
    stdio: ["ignore", output, output],
  });
  child.unref();
  const dataDir = join(process.env.HOME ?? "", ".dawnshift");
  const settings = readFileSync(join(dataDir, "settings.json"), "utf8");
  const others = readdirSync(join(state, "services"));
  const service = { pid: child.pid as number, path, settings, others } satisfies Service;
  writeFileSync(file, JSON.stringify(service));
}
