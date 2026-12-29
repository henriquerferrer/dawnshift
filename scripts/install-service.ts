// The rest of install-service.sh, which starts this with the path of the Node that it found.
import { spawnSync } from "node:child_process";
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { holdLock } from "../src/core/lock.ts";
import { projectsPath } from "../src/core/project.ts";
import { dataDir, logPath, readSettings } from "../src/core/settings.ts";
import { updateLock, updatePath, versionsPath } from "../src/core/update.ts";
import { isCloned, withFreshCheckout } from "../src/runner/projects/checkout.ts";
import { readProject } from "../src/runner/projects/project.ts";
import { checkLogin, command, installed, MARK, services, startCommands, stop } from "./launchd.ts";
import { look, run as runIn, save, shown } from "./shell.ts";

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
  if (isDry) console.log(shown(program, ...args));
  else runIn(ROOT, program, ...args);
}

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
  checkLogin();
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

const COMMAND = command(node, ROOT, dir);

function writeCommand(): void {
  const { path, file } = COMMAND;
  if (existsSync(path) && !readFileSync(path, "utf8").includes(MARK)) {
    throw new Error(`${path} is there already, and not Dawnshift's. Move it away first.`);
  }
  mkdirSync(dirname(path), { recursive: true });
  save(path, file, 0o755);
}

/** Has new terminals look in the command's folder, when this one does not. */
function putOnPath(): void {
  const folder = dirname(COMMAND.path);
  if ((process.env.PATH ?? "").split(delimiter).includes(folder)) return;
  const profile = join(homedir(), ".zprofile");
  const line = 'export PATH="$HOME/.local/bin:$PATH"';
  const text = existsSync(profile) ? readFileSync(profile, "utf8") : "";
  if (text.split("\n").includes(line)) return;
  const before = text === "" || text.endsWith("\n") ? text : `${text}\n`;
  writeFileSync(profile, `${before}${line}\n`);
}

/** macOS asks the owner before a service may read these folders, or refuses it. */
function warnAboutFolder(): void {
  const [first = ""] = relative(homedir(), ROOT).split("/");
  if (!["Desktop", "Documents", "Downloads"].includes(first)) return;
  console.log(
    `Note: macOS keeps services out of ~/${first} unless you allow it. A copy of Dawnshift in another folder has no such trouble.`,
  );
}

/**
 * The copy that an update made and the services run from, unless it is this one. An older version
 * could not use the database any more.
 */
function updatedCopy(): string | undefined {
  const root = installed()?.root;
  if (!root || !existsSync(root)) return undefined;
  const isUpdate =
    existsSync(versionsPath(dir)) && dirname(root) === realpathSync(versionsPath(dir));
  return isUpdate && root !== ROOT ? root : undefined;
}

async function install(): Promise<void> {
  if (options.some((option) => option !== "--dry-run")) {
    throw new Error("Usage: just install-service [--dry-run]");
  }
  if (existsSync(updatePath(dir))) {
    throw new Error(
      "An update is under way or did not finish. If it did not, `just update` undoes it, so run that first.",
    );
  }
  const updated = updatedCopy();
  if (updated) {
    console.log(`Dawnshift was updated, so this installs ${updated} again.`);
    const script = join(updated, "scripts/install-service.sh");
    process.exitCode = spawnSync("bash", [script, ...options], { stdio: "inherit" }).status ?? 1;
    return;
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
  if (!isDry) holdLock(updateLock(dir), "An update or another install is under way.");
  await step(`keep the Claude token in ${TOKEN}, and ask for it if it is not there`, keepToken);
  run("just", "build");
  await step(`write ${projectsPath(dir)} and clone the project, if they are missing`, setUpProject);
  run("just", "agent-image");
  run("tailscale", "serve", "--bg", `${port}`);
  await step(`save the address that Tailscale gives the app in ${join(dir, "settings.json")}`, () =>
    saveOrigin(app),
  );
  await step(`write the command ${COMMAND.path}, in a folder on the PATH`, () => {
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
  for (const service of both) {
    await step(`stop ${service.label}, if it is there`, () => stop(service.label));
    for (const words of startCommands(service)) run(...words);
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
