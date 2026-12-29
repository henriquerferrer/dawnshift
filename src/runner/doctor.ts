// Looks for what Dawnshift needs on this computer. The runner does it, because it has the PATH and
// the logins of the service, and `dawnshift doctor` prints it. It only looks, and changes nothing.
import { execFile } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { statfs } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { promisify, stripVTControlCharacters } from "node:util";
import { type Diagnosis, Health } from "../core/contract.ts";
import { readSettings, workDir } from "../core/settings.ts";
import type { Role } from "./container/container.ts";
import { docker, IMAGE } from "./container/docker.ts";
import { withoutLineEnd } from "./container/gate.ts";
import { askClaude, checkRole, missingTools } from "./container/trial.ts";
import { logIn, mayPush, PROGRAMS, type Programs } from "./merge/github.ts";
import { isCloned, PROGRAM_PATH } from "./projects/checkout.ts";
import { type Project, readProject, realPath } from "./projects/project.ts";

const start = promisify(execFile);

/** What a test puts in the place of the real thing. */
export type Parts = {
  /** The folders in which the service finds its programs. */
  path: string;
  programs: Programs;
  docker: (...args: string[]) => Promise<string>;
  /** Where Docker Desktop keeps its settings. */
  dockerSettings: string;
  /** How long reading them may take, in milliseconds. */
  dockerSettingsWait: number;
  checkRole: (dir: string, role: Role) => Promise<void>;
  missingTools: (dir: string, tools: readonly string[]) => Promise<string[]>;
  askClaude: (dir: string) => Promise<"answered" | "used_up">;
  fetch: typeof fetch;
  /** The room on the disk that a folder is on, in bytes. */
  freeSpace: (folder: string) => Promise<number>;
};

/** How long one of the small programs may take, in milliseconds. */
const PATIENCE = 20_000;

const REAL: Parts = {
  path: PROGRAM_PATH,
  programs: PROGRAMS,
  docker,
  dockerSettings: join(homedir(), "Library/Group Containers/group.com.docker/settings-store.json"),
  dockerSettingsWait: PATIENCE,
  checkRole,
  missingTools,
  askClaude: (dir) => askClaude(dir),
  fetch,
  freeSpace: async (folder) => {
    const { bavail, bsize } = await statfs(folder);
    return bavail * bsize;
  },
};

const ROLES: readonly Role[] = ["builder", "fixer", "reviewer", "security_reviewer"];
const INSTALL = "run `just install-service`";
const GB = 1024 ** 3;
/** The room that an image, a few clones and what is built in them need, in GB. */
const ROOM = 20;

/** A failure with a way to fix it that is not the usual one of its check. */
class Trouble extends Error {
  readonly fix: string;
  constructor(message: string, fix: string) {
    super(message);
    this.fix = fix;
  }
}

/** What a check found: that things are in order, or something that the owner should know. */
type Found = string | { note: string };

async function check(name: string, fix: string, look: () => Promise<Found>): Promise<Diagnosis> {
  try {
    const found = await look();
    if (typeof found === "string") return { name, state: "ok", says: oneLine(found), fix: null };
    return { name, state: "note", says: oneLine(found.note), fix: null };
  } catch (error) {
    const says = oneLine(error instanceof Error ? error.message : String(error));
    return { name, state: "failed", says, fix: error instanceof Trouble ? error.fix : fix };
  }
}

/** The text without what could change a terminal, because programs and servers have a say in it. */
function oneLine(text: string): string {
  const line = stripVTControlCharacters(text)
    .replace(/[\p{Cc}\s]+/gu, " ")
    .trim();
  return line.length > 400 ? `${line.slice(0, 400)}…` : line;
}

/** `dir` is the data folder. */
export async function checkUp(dir: string, given: Partial<Parts> = {}): Promise<Diagnosis[]> {
  const parts = { ...REAL, ...given };
  const found: Diagnosis[] = [];
  /** Does a check, unless one of those that it builds on has failed. */
  const look = async (
    name: string,
    fix: string,
    fn: () => Promise<Found>,
    ...after: (Diagnosis | undefined)[]
  ): Promise<Diagnosis> => {
    const first = after.find((one) => one && one.state !== "ok" && one.state !== "note");
    const says = first && `not looked at, because of this one: ${first.name}`;
    const one: Diagnosis = says
      ? { name, state: "skipped", says, fix: null }
      : await check(name, fix, fn);
    found.push(one);
    return one;
  };

  const git = await look("git", "run `brew install git`", () => checkGit(parts));
  const gh = await look("gh", "run `brew install gh`", () => checkGh(parts));
  await look("jq", "run `brew install jq`", () => print(parts, "jq", "--version"));

  let project: Project | undefined;
  const read = await look(
    "The project",
    INSTALL,
    async () => {
      project = readProject(dir);
      const { name, checkout } = project;
      if (await isCloned(project)) return `${name}, in ${checkout}`;
      const state = existsSync(join(checkout, ".git")) ? "empty" : "missing";
      throw new Error(`Dawnshift's clone of ${name} in ${checkout} is ${state}`);
    },
    git,
  );
  const known = () => project as Project;
  const login = await look(
    "The GitHub login",
    "run `gh auth login`",
    async () => {
      const { GH_TOKEN } = await logIn(known(), parts.programs).catch(() => ({ GH_TOKEN: "" }));
      if (!GH_TOKEN) throw new Error("gh has no login that the runner can use");
      return "gh is logged in";
    },
    gh,
    read,
  );
  await look(
    "Access to the project",
    `run \`gh auth login\` with an account that may push to the project`,
    async () => {
      if (await mayPush(known(), parts.programs)) return `the account may push to ${known().name}`;
      throw new Error(`the account that gh is logged in with may not push to ${known().name}`);
    },
    login,
    read,
  );

  let system = "";
  const running = await look("Docker", "open Docker Desktop, and wait until it runs", async () => {
    try {
      system = await parts.docker("info", "--format", "{{.OperatingSystem}}");
    } catch (error) {
      const { message } = error as Error;
      if (!message.includes("not installed")) throw error;
      throw new Trouble(message, "install Docker Desktop from docker.com, and open it");
    }
    // Version 28 of `docker info` ends well when Docker is off, and prints nothing here.
    if (!system) throw new Error("Docker is not running");
    return `${system} is running`;
  });
  await look("Docker at login", `turn on "${AT_LOGIN}" in Docker Desktop, ${WHERE}`, () =>
    startsAtLogin(parts, system),
  );
  const image = await look(
    "The agent image",
    "run `just agent-image`",
    async () => {
      if (await parts.docker("image", "ls", "--quiet", IMAGE)) return `${IMAGE} is there`;
      throw new Error(`${IMAGE} is missing`);
    },
    running,
  );
  const token = await look(
    "The Claude token",
    `remove ${join(dir, "claude-token")} if it is there, run \`claude setup-token\`, and give the token to \`just install-service\``,
    async () => checkToken(join(dir, "claude-token")),
  );

  const needs = [running, image, token, read];
  for (const role of ROLES) {
    await look(
      `The container of a ${role.replace("_", " ")}`,
      "correct what it names, such as proxy settings in ~/.docker/config.json, and restart Docker Desktop",
      async () => {
        await parts.checkRole(dir, role);
        return "it is closed as it should be";
      },
      ...needs,
    );
  }
  await look(
    "The project's tools",
    "add what is missing to agents/Dockerfile, and run `just agent-image`",
    async () => {
      const { tools = [] } = known();
      if (tools.length === 0) return { note: "projects.json names no tools to look for" };
      const missing = await parts.missingTools(dir, tools);
      if (missing.length > 0) throw new Error(`the agent image has no ${missing.join(", ")}`);
      return `the agent image has ${tools.join(", ")}`;
    },
    ...needs,
  );
  await look(
    "A question to Claude",
    `if it is the login, run \`claude setup-token\`, remove ${join(dir, "claude-token")}, and run \`just install-service\``,
    async () => {
      if ((await parts.askClaude(dir)) === "answered") return "Claude answers through the gate";
      return { note: "the login works, but the Claude plan is used up for now, so a run waits" };
    },
    ...needs,
  );

  await look("The address", INSTALL, () => checkAddress(dir, parts));
  await look(
    "Sleep",
    "run `sudo pmset -a sleep 0`, because Start cannot reach a Mac that sleeps",
    () => checkSleep(parts),
  );
  await look("After a power cut", "log in", () => checkPowerCut(parts));
  await look("Disk space", `make room on the disk: at least ${ROOM} GB`, () =>
    checkSpace(dir, parts),
  );
  return found;
}

/** What a program prints, found the way the service finds it. */
async function print({ path }: Parts, program: string, ...args: string[]): Promise<string> {
  try {
    const env = { ...process.env, PATH: path };
    return (await start(program, args, { env, timeout: PATIENCE })).stdout.trim();
  } catch (error) {
    const { code, stderr, message } = error as Error & { code?: unknown; stderr?: string };
    if (code === "ENOENT") {
      const folders = path.split(":").join(", ");
      throw new Error(`it is not in ${folders}, where Dawnshift looks for it`, { cause: error });
    }
    throw new Error(stderr?.trim() || message, { cause: error });
  }
}

/** Dawnshift uses an option, `--attr-source`, that came with this version. */
const GIT = [2, 41] as const;

async function checkGit(parts: Parts): Promise<string> {
  const said = await print(parts, "git", "--version");
  const [, major = 0, minor = 0] = (/(\d+)\.(\d+)/.exec(said) ?? []).map(Number);
  if (major > GIT[0] || (major === GIT[0] && minor >= GIT[1])) return said;
  throw new Error(`${said} is too old: Dawnshift needs ${GIT.join(".")}`);
}

async function checkGh(parts: Parts): Promise<string> {
  // Without this option Dawnshift cannot read the log of a failed check.
  const option = "--allow-escape-sequences";
  if ((await print(parts, "gh", "api", "--help")).includes(option)) return "gh is there";
  throw new Trouble(`gh is too old: it does not know ${option}`, "run `brew upgrade gh`");
}

const AT_LOGIN = "Start Docker Desktop when you sign in to your computer";
const WHERE = "under Settings > General";

async function startsAtLogin(
  { dockerSettings, dockerSettingsWait }: Parts,
  system: string,
): Promise<Found> {
  if (system && system !== "Docker Desktop") {
    return { note: `${system} is not Docker Desktop: see to it that it starts when you log in` };
  }
  let text: string;
  try {
    text = await readOthersFile(dockerSettings, dockerSettingsWait);
  } catch (error) {
    if ((error as { stderr?: string }).stderr?.includes("No such file")) {
      throw new Error("Docker Desktop has no settings here yet", { cause: error });
    }
    return {
      note: `the runner may not read Docker's settings: look ${WHERE} whether "${AT_LOGIN}" is on`,
    };
  }
  if (JSON.parse(text).AutoStart === true) return "Docker Desktop starts when you log in";
  throw new Error("Docker Desktop does not start when you log in");
}

/**
 * Reads another app's file. macOS may ask the owner first whether the runner can do that, and until
 * somebody answers, opening the file waits. Node cannot call that off, so another process does it.
 */
async function readOthersFile(path: string, longest: number): Promise<string> {
  const options = { env: { LC_ALL: "C" }, timeout: longest, killSignal: "SIGKILL" } as const;
  // Not every process that waits for the system ends when it is killed.
  const late = pause(longest, undefined, { ref: false }).then(() => {
    throw new Error("it took too long");
  });
  return (await Promise.race([start("/bin/cat", [path], options), late])).stdout;
}

function checkToken(path: string): string {
  const file = statSync(path, { throwIfNoEntry: false });
  if (!file) throw new Error(`there is no Claude token in ${path}`);
  if ((file.mode & 0o077) !== 0) {
    throw new Trouble(`others can read ${path}`, `run \`chmod 600 ${path}\``);
  }
  // As the gate reads it.
  if (!/^[\x21-\x7e]+$/.test(withoutLineEnd(readFileSync(path, "utf8")))) {
    throw new Error(`${path} does not hold one word`);
  }
  return "it is there, and only you can read it";
}

async function checkAddress(dir: string, parts: Parts): Promise<string> {
  const { origin } = readSettings(dir);
  if (!origin) throw new Error(`settings.json in ${dir} has no "origin"`);
  if (!origin.startsWith("https:")) throw new Error(`${origin} has no certificate`);
  let response: Response;
  try {
    const signal = AbortSignal.timeout(30_000);
    response = await parts.fetch(`${origin}/api/health`, { signal, redirect: "manual" });
  } catch (error) {
    const { message, cause } = error as Error;
    const reason = cause instanceof Error ? cause.message : message;
    const { code = "" } = (cause ?? {}) as NodeJS.ErrnoException;
    if (/CERT|SELF_SIGNED|SSL|TLS|ISSUER|VERIFY/.test(code)) {
      throw new Trouble(
        `the certificate of ${origin} is not valid: ${reason}`,
        `turn on HTTPS certificates under DNS in Tailscale's admin console, and ${INSTALL}`,
      );
    }
    const fix = `see to it that Tailscale is connected on this Mac, and ${INSTALL}`;
    throw new Trouble(`${origin} does not answer: ${reason}`, fix);
  }
  if (!response.ok) throw new Error(`${origin} answers with the error ${response.status}`);
  const { success } = Health.safeParse(await response.json().catch(() => undefined));
  if (!success) throw new Error(`what answers at ${origin} is not Dawnshift`);
  return `${origin} leads to the app, with a valid certificate`;
}

async function checkSleep(parts: Parts): Promise<string> {
  const said = await print(parts, "pmset", "-g");
  const setting = (name: string) =>
    Number(new RegExp(`^\\s*${name}\\s+(\\d+)`, "m").exec(said)?.[1] ?? Number.NaN);
  const minutes = setting("sleep");
  if (minutes === 0 || setting("SleepDisabled") === 1) return "the Mac does not sleep by itself";
  if (Number.isNaN(minutes)) throw new Error("pmset does not say whether the Mac sleeps");
  const after = `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  throw new Error(`the Mac falls asleep after ${after} without use`);
}

async function checkPowerCut(parts: Parts): Promise<Found> {
  const [file, key] = ["/Library/Preferences/com.apple.loginwindow", "autoLoginUser"];
  // It fails when there is no such setting.
  const user = await print(parts, "defaults", "read", file, key).catch(() => "");
  if (user === userInfo().username) return "this Mac logs you in by itself";
  return { note: "nothing runs until you log in, because automatic login is off for you" };
}

async function checkSpace(dir: string, parts: Parts): Promise<string> {
  // The work folder need not be there yet.
  let work = realPath(workDir(dir));
  while (!existsSync(work)) work = dirname(work);
  const free = Math.min(await parts.freeSpace(dir), await parts.freeSpace(work)) / GB;
  if (free >= ROOM) return `${Math.floor(free)} GB are free`;
  throw new Error(`${Math.floor(free)} GB are free, and runs need ${ROOM} GB`);
}
