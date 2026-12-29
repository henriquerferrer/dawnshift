// The rest of install-service.sh, which starts this with the path of the Node that it found.
import { spawnSync } from "node:child_process";
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, relative } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { projectsPath } from "../src/core/project.ts";
import { dataDir, logPath, readSettings } from "../src/core/settings.ts";
import { isCloned, withFreshCheckout } from "../src/runner/projects/checkout.ts";
import { readProject } from "../src/runner/projects/project.ts";
import { services } from "./launchd.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
const [node = process.execPath, ...options] = process.argv.slice(2);
const isDry = options.includes("--dry-run");
const dir = dataDir();

/** Shows a step that is not one command, and does it unless this is a dry run. */
async function step(says: string, fn: () => void | Promise<void>): Promise<void> {
  console.log(`- ${says}`);
  if (!isDry) await fn();
}

/** Shows a command, and runs it in this terminal unless this is a dry run. */
function run(program: string, ...args: string[]): void {
  const words = [program, ...args].map((word) =>
    /^[\w./:=@-]+$/.test(word) ? word : quoted(word),
  );
  console.log(`$ ${words.join(" ")}`);
  if (isDry) return;
  const { status, error } = spawnSync(program, args, { cwd: ROOT, stdio: "inherit" });
  if (error) throw error;
  if (status !== 0) throw new Error(`${program} did not work, so nothing after it was done.`);
}

/** Runs a command that only looks. Returns what it prints, or undefined when it fails. */
function look(program: string, ...args: string[]): string | undefined {
  const { status, stdout } = spawnSync(program, args, { encoding: "utf8" });
  return status === 0 ? stdout : undefined;
}

const quoted = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;

/** Writes a file in one step, so that nobody reads half of it. */
function save(path: string, text: string, mode: number): void {
  const draft = `${path}.new`;
  rmSync(draft, { force: true });
  writeFileSync(draft, text, { mode });
  renameSync(draft, path);
}

const DOMAIN = `gui/${process.getuid?.()}`;

const PROGRAMS = {
  just: "run `brew install just`",
  docker: "install Docker Desktop from docker.com, and open it",
  tailscale: "install Tailscale from tailscale.com, and turn on its command line in its settings",
  launchctl: "Dawnshift's services need a Mac",
};

function checkPrograms(): void {
  const folders = (process.env.PATH ?? "").split(delimiter);
  for (const [program, fix] of Object.entries(PROGRAMS)) {
    const isThere = folders.some((folder) => {
      try {
        accessSync(join(folder, program), constants.X_OK);
        return true;
      } catch {
        return false;
      }
    });
    if (!isThere) throw new Error(`${program} is missing: ${fix}.`);
  }
  if (look("launchctl", "print", DOMAIN) === undefined) {
    throw new Error(
      "The services need you to be logged in at this Mac's own screen, not over ssh.",
    );
  }
}

/** Reads a line from the terminal, which does not show it. bash has a way to do that. */
function askForToken(): string {
  const prompt = "Claude token (from `claude setup-token`; it is not shown): ";
  const script = 'IFS= read -rs -p "$1" token; echo >&2; printf %s "$token"';
  const { stdout } = spawnSync("/bin/bash", ["-c", script, "bash", prompt], {
    encoding: "utf8",
    stdio: ["inherit", "pipe", "inherit"],
  });
  const token = stdout.trim();
  if (!/^[\x21-\x7e]+$/.test(token)) {
    throw new Error("That is no token: it is empty or not one word. Run this again.");
  }
  return token;
}

const TOKEN = join(dir, "claude-token");

function keepToken(): void {
  const isThere = existsSync(TOKEN) && readFileSync(TOKEN, "utf8").trim() !== "";
  if (isThere) chmodSync(TOKEN, 0o600);
  else save(TOKEN, `${askForToken()}\n`, 0o600);
}

async function setUpProject(): Promise<void> {
  const path = projectsPath(dir);
  if (!existsSync(path)) {
    const project = JSON.parse(readFileSync(join(ROOT, "scripts/caduceus.json"), "utf8"));
    save(path, `${JSON.stringify([project], null, 2)}\n`, 0o600);
  }
  const project = readProject(dir);
  // The runner sees to a clone that has the project in it.
  if (!(await isCloned(project))) await withFreshCheckout(project, () => {});
}

const Served = z.object({
  Web: z
    .record(
      z.string(),
      z.object({ Handlers: z.record(z.string(), z.object({ Proxy: z.string().optional() })) }),
    )
    .nullish(),
});

/** What Tailscale serves at this Mac's own address: the address, and where it leads. */
function served(): { origin: string; to: string } | undefined {
  const { Web } = Served.parse(JSON.parse(look("tailscale", "serve", "status", "--json") || "{}"));
  for (const [address, { Handlers }] of Object.entries(Web ?? {})) {
    const main = Handlers["/"];
    if (address.endsWith(":443") && main) {
      return { origin: `https://${address.slice(0, -4)}`, to: main.Proxy ?? "something else" };
    }
  }
  return undefined;
}

function refuseTakenAddress(to: string): void {
  const now = served();
  if (!now || now.to === to) return;
  throw new Error(
    `${now.origin} leads to ${now.to} already. If that can go, run \`tailscale serve --https=443 off\`, and then this again.`,
  );
}

function saveOrigin(to: string): void {
  const now = served();
  if (now?.to !== to) throw new Error("Tailscale does not say at which address it serves the app.");
  if (readSettings(dir).origin === now.origin) return;
  const path = join(dir, "settings.json");
  const settings = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  save(path, `${JSON.stringify({ ...settings, origin: now.origin }, null, 2)}\n`, 0o600);
}

const COMMAND = join(homedir(), ".local/bin/dawnshift");
const MARK = "# Written by Dawnshift's install-service.";

function writeCommand(): void {
  if (existsSync(COMMAND) && !readFileSync(COMMAND, "utf8").includes(MARK)) {
    throw new Error(`${COMMAND} is there already, and not Dawnshift's. Move it away first.`);
  }
  mkdirSync(dirname(COMMAND), { recursive: true });
  const text = `#!/bin/sh
${MARK}
[ -n "$DAWNSHIFT_DATA_DIR" ] || DAWNSHIFT_DATA_DIR=${quoted(dir)}
export DAWNSHIFT_DATA_DIR
exec ${quoted(node)} ${quoted(join(ROOT, "src/cli/main.ts"))} "$@"
`;
  save(COMMAND, text, 0o755);
}

/** Has new terminals look in the command's folder, when this one does not. */
function putOnPath(): void {
  const folder = dirname(COMMAND);
  if ((process.env.PATH ?? "").split(delimiter).includes(folder)) return;
  const profile = join(homedir(), ".zprofile");
  const line = 'export PATH="$HOME/.local/bin:$PATH"';
  const text = existsSync(profile) ? readFileSync(profile, "utf8") : "";
  if (text.split("\n").includes(line)) return;
  const before = text === "" || text.endsWith("\n") ? text : `${text}\n`;
  writeFileSync(profile, `${before}${line}\n`);
}

/** Takes a service away, if it is there, and waits until it is gone. */
async function stop(label: string): Promise<void> {
  const service = `${DOMAIN}/${label}`;
  const isThere = () => look("launchctl", "print", service) !== undefined;
  if (!isThere()) return;
  look("launchctl", "bootout", service);
  for (const end = Date.now() + 60_000; isThere(); ) {
    if (Date.now() > end) throw new Error(`${label} does not stop.`);
    await pause(200);
  }
}

/** macOS asks the owner before a service may read these folders, or refuses it. */
function warnAboutFolder(): void {
  const [first = ""] = relative(homedir(), ROOT).split("/");
  if (!["Desktop", "Documents", "Downloads"].includes(first)) return;
  console.log(
    `Note: macOS keeps services out of ~/${first} unless you allow it. A copy of Dawnshift in another folder has no such trouble.`,
  );
}

async function install(): Promise<void> {
  if (options.some((option) => option !== "--dry-run")) {
    throw new Error("Usage: just install-service [--dry-run]");
  }
  warnAboutFolder();
  const { port } = isDry && !existsSync(dir) ? { port: 7788 } : readSettings(dir);
  const app = `http://127.0.0.1:${port}`;
  if (!isDry) {
    checkPrograms();
    refuseTakenAddress(app);
  }

  await step(`make ${dir} a folder that only you can open`, () => {
    mkdirSync(dirname(logPath(dir, "app")), { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
  });
  await step(`keep the Claude token in ${TOKEN}, and ask for it if it is not there`, keepToken);
  run("just", "build");
  await step(`write ${projectsPath(dir)} and clone the project, if they are missing`, setUpProject);
  run("just", "agent-image");
  run("tailscale", "serve", "--bg", `${port}`);
  await step(`save the address that Tailscale gives the app in ${join(dir, "settings.json")}`, () =>
    saveOrigin(app),
  );
  await step(`write the command ${COMMAND}, in a folder on the PATH`, () => {
    writeCommand();
    putOnPath();
  });

  const both = services(node, ROOT, dir);
  for (const { path, file } of both) {
    await step(`write ${path}`, () => {
      mkdirSync(dirname(path), { recursive: true });
      save(path, file, 0o644);
    });
    if (isDry) console.log(file);
  }
  for (const { label, path } of both) {
    await step(`stop ${label}, if it is there`, () => stop(label));
    // Somebody may have turned it off, and then it does not start.
    run("launchctl", "enable", `${DOMAIN}/${label}`);
    run("launchctl", "bootstrap", DOMAIN, path);
  }
  if (isDry) return;
  console.log(
    "\nThe app and the runner are started. `just doctor` says what is missing. In a new terminal, `dawnshift doctor` does the same, and `dawnshift pair` lets your phone in.",
  );
}

try {
  await install();
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
