// The containers that agents work in. An agent runs commands without asking, so what keeps that
// safe is what is not in its container: a login, a folder of this computer besides the run's own,
// and a way out to anything but the gate.
import { type ChildProcess, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { statSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Run } from "../../core/runs.ts";
import { readProject, realPath } from "../projects/project.ts";
import type { Command } from "../workspace/commits.ts";
import { createWorkspace, type Owner } from "../workspace/folders.ts";
import { docker, dockerEnv, IMAGE } from "./docker.ts";
import { GATE, GATE_PORT, MADE_UP_TOKEN, TOKEN_FILE } from "./gate.ts";

export type Role = "builder" | "fixer" | "reviewer" | "security_reviewer";

/** Tells what this runner started from what one before it did. */
const RUNNER = randomBytes(4).toString("hex");
let started = 0;

/** The names of the run's gate and its two networks: the agents' own, and the gate's way out. */
export function namesOf({ id }: Owner): { gate: string; inner: string; out: string } {
  const inner = `dawnshift-${RUNNER}-run-${id}`;
  return { inner, out: `${inner}-out`, gate: `${inner}-gate` };
}

const DATA = "dawnshift.data";
const RUN = "dawnshift.run";
const STARTED_BY = "dawnshift.runner";
const labels = (dir: string, { id }: Owner) => [
  ...["--label", `${DATA}=${realPath(resolve(dir))}`],
  ...["--label", `${STARTED_BY}=${RUNNER}`],
  ...["--label", `${RUN}=${id}`],
];

/** Whom the containers run as: the runner's own user, so that both can use the run's files. */
export function user(): string {
  const [uid, gid] = [process.getuid?.(), process.getgid?.()];
  if (!uid || gid === undefined)
    throw new Error("containers cannot run as root, so nor can the runner");
  return `${uid}:${gid}`;
}

/** What holds for the agents' containers and for the gate. */
const closed = (dir: string, run: Owner) => [
  "--init",
  ...["--pull", "never"],
  ...["--user", user()],
  ...["--cap-drop", "ALL"],
  ...["--security-opt", "no-new-privileges"],
  "--read-only",
  // Without these two there would be more folders that anyone can write in.
  ...["--ipc", "none"],
  ...["--tmpfs", "/dev/mqueue:ro"],
  ...labels(dir, run),
];

/** How much memory, in GB, and how many processes an agent's container can have. */
export const LIMITS = { memory: 6, processes: 2048 };

/** Memory, without swap. */
const memory = (size: string) => ["--memory", size, "--memory-swap", size];

function mount(from: string, to: string, readonly = false): string {
  // Docker reads it as a line of CSV.
  const source = `src=${from}`;
  const quoted = /[",\n]/.test(source) ? `"${source.replaceAll('"', '""')}"` : source;
  return `type=bind,${quoted},dst=${to}${readonly ? ",readonly" : ""}`;
}

/** Each variable that an agent has. None is taken from the runner's own environment. */
export function agentEnv(folder: string): Record<string, string> {
  const gate = `http://${GATE}:${GATE_PORT}`;
  return {
    HOME: `/work/${folder}/home`,
    PATH: "/usr/local/go/bin:/usr/local/bin:/usr/bin:/bin",
    LANG: "C.UTF-8",
    XDG_CACHE_HOME: `/work/${folder}/cache`,
    GOPATH: `/work/${folder}/cache/go`,
    GIT_NO_REPLACE_OBJECTS: "1",
    ANTHROPIC_BASE_URL: gate,
    CLAUDE_CODE_OAUTH_TOKEN: MADE_UP_TOKEN,
    // Updates and usage reports, which the gate would refuse.
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    HTTPS_PROXY: gate,
    https_proxy: gate,
    NO_PROXY: GATE,
    no_proxy: GATE,
  };
}

export const HOSTNAME = "agent";

/** The folders that a container has, and whether it can write in them. */
export function mountsOf(role: Role, folder: string): { name: string; writable: boolean }[] {
  const builds = role === "builder" || role === "fixer";
  if (builds ? folder !== "build" : !/^review-\d+$/.test(folder)) {
    throw new Error(`a ${role} does not work in ${folder}`);
  }
  return [
    { name: folder, writable: true },
    { name: "in", writable: false },
    // A reviewer has none: nothing that it writes comes back.
    ...(builds ? [{ name: "out", writable: true }] : []),
  ];
}

/** What `docker` is told in order to run a command as an agent of that role. */
export function agentArgs(
  dir: string,
  run: Owner,
  role: Role,
  { folder, args }: Command,
): string[] {
  const mounts = mountsOf(role, folder);
  const workspace = createWorkspace(dir, run);
  const { inner } = namesOf(run);
  return [
    "run",
    "--rm",
    "--interactive",
    // What it says goes to the runner. Docker would keep a second copy.
    ...["--log-driver", "none"],
    ...["--name", `${inner}-${role}-${++started}`],
    ...["--network", inner],
    ...closed(dir, run),
    ...memory(`${LIMITS.memory}g`),
    ...["--pids-limit", `${LIMITS.processes}`],
    // Go and `just` run programs from there.
    ...["--tmpfs", "/tmp:rw,exec,nosuid,nodev,mode=1777,size=2g"],
    ...["--hostname", HOSTNAME],
    ...["--workdir", `/work/${folder}`],
    ...mounts.flatMap(({ name, writable }) => [
      "--mount",
      mount(join(workspace, name), `/work/${name}`, !writable),
    ]),
    ...Object.entries(agentEnv(folder)).flatMap(([name, value]) => ["--env", `${name}=${value}`]),
    IMAGE,
    ...args,
  ];
}

/**
 * Runs one command in a new container, as an agent of that role, and returns the process. The gate
 * has to be open, which `checkContainer` sees to. `dir` is the data folder.
 */
export function inContainer(dir: string, run: Run, role: Role, command: Command): Contained {
  return startAgent(agentArgs(dir, run, role, command));
}

/** How long a container has to end by itself after its process was told to. */
const GRACE = 10_000;

/** The `docker` that a container runs in. */
export type Contained = ChildProcess & {
  /**
   * Settles once the process has ended and its container is gone, which can be later. Rejects when
   * the container could not be removed.
   */
  gone: Promise<void>;
};

/** Starts a container from its arguments. It goes when its process does, however that ends. */
export function startAgent(args: string[]): Contained {
  const name = args[args.indexOf("--name") + 1] as string;
  const child = spawn("docker", args, { env: dockerEnv() });
  const complain = (error: Error) => console.error(error.message);
  const remove = () => removeContainers([name]);
  const gone = new Promise<void>((done, fail) => {
    child.once("exit", (_, signal) => {
      // A killed `docker` leaves its container running.
      if (signal || child.killed) remove().then(done, fail);
      else done();
    });
  });
  // Not everybody waits for it.
  gone.catch(complain);
  const kill = child.kill.bind(child);
  child.kill = (signal) => {
    // The program in the container gets the signal too, but it can ignore that.
    const timer = setTimeout(() => remove().catch(complain), GRACE).unref();
    child.once("exit", () => clearTimeout(timer));
    return kill(signal);
  };
  return Object.assign(child, { gone });
}

/** What `docker` is told in order to start the run's gate. */
export function gateArgs(dir: string, run: Owner): string[] {
  const { gate, inner, out } = namesOf(run);
  return [
    "run",
    "--detach",
    ...["--log-opt", "max-size=1m"],
    ...["--name", gate],
    ...["--network", `name=${inner},alias=${GATE}`],
    ...["--network", out],
    ...closed(dir, run),
    ...memory("1g"),
    ...["--pids-limit", "128"],
    ...["--mount", mount(join(realPath(resolve(dir)), "claude-token"), TOKEN_FILE, true)],
    IMAGE,
    ...["node", "/opt/dawnshift/gate.ts", ...readProject(dir).allowedHosts],
  ];
}

const unchanged = (args: string[]) => args;
let lastTurn: Promise<unknown> = Promise.resolve();

/** Opening and closing take turns, because both work on the same containers. */
function inTurn<T>(fn: () => Promise<T>): Promise<T> {
  const turn = lastTurn.then(fn);
  lastTurn = turn.catch(() => {});
  return turn;
}

/**
 * Makes sure that the run has its networks, and a gate that goes by `projects.json` and the login
 * as they are now. Whatever a runner before this one left is removed first.
 */
export function openGate(dir: string, run: Owner, change = unchanged): Promise<void> {
  return inTurn(async () => {
    const args = change(gateArgs(dir, run));
    const setup = createHash("sha256")
      .update(JSON.stringify([args, loginOf(dir)]))
      .digest("hex");
    await removeLeftovers(dir);
    if (!(await docker("image", "ls", "--quiet", IMAGE))) {
      throw new Error("the agent image is missing: run `just agent-image`");
    }
    const { gate, inner, out } = namesOf(run);
    const format = `{{.State.Running}} {{index .Config.Labels "dawnshift.setup"}}`;
    const there = await docker("container", "inspect", "--format", format, gate).catch(() => "");
    if (there === `true ${setup}`) return;

    await removeContainers([gate]);
    // Without an address of this computer on it, which an internal network has otherwise.
    const isolated = "com.docker.network.bridge.gateway_mode_ipv4=isolated";
    await ensureNetwork(dir, run, inner, "--internal", "--ipv6=false", "--opt", isolated);
    const address = "{{range .IPAM.Config}}{{json .Gateway}}{{end}}";
    if ((await docker("network", "inspect", "--format", address, inner)) !== '""') {
      throw new Error("this version of Docker cannot keep a network apart from this computer");
    }
    await ensureNetwork(dir, run, out);
    const [first, ...rest] = args as [string, ...string[]];
    await docker(first, "--label", `dawnshift.setup=${setup}`, ...rest);
    await untilReady(gate);
  });
}

/** Tells one login file from the next, without its contents. Throws when there is no login. */
function loginOf(dir: string): string {
  const path = join(dir, "claude-token");
  const file = statSync(path, { throwIfNoEntry: false });
  if (!file?.isFile() || file.size === 0) throw new Error(`there is no Claude login in ${path}`);
  return `${file.ino} ${file.mtimeMs}`;
}

async function ensureNetwork(dir: string, run: Owner, name: string, ...how: string[]) {
  const filter = `name=^${name}$`;
  if (await docker("network", "ls", "--quiet", "--filter", filter)) return;
  await docker("network", "create", ...how, ...labels(dir, run), name);
}

async function untilReady(gate: string): Promise<void> {
  const format = "{{.State.Running}}";
  let said = "";
  for (let tries = 0; tries < 100; tries++) {
    const running = await docker("container", "inspect", "--format", format, gate);
    said = await docker("logs", gate);
    if (said.split("\n").includes("ready")) return;
    if (running !== "true") break;
    await sleep(100);
  }
  throw new Error(`the gate did not start: ${said || "it says nothing"}`);
}

/** Removes the run's containers and networks. */
export function closeGate(dir: string, run: Owner): Promise<void> {
  return inTurn(() => removeWhere(dir, (labels) => labels[RUN] === String(run.id)));
}

/** Removes the containers and networks of the runners on this data folder that came before. */
export function removeLeftovers(dir: string): Promise<void> {
  return removeWhere(dir, (labels) => labels[STARTED_BY] !== RUNNER);
}

type Labels = Record<string, string | undefined>;

async function removeWhere(dir: string, chosen: (labels: Labels) => boolean): Promise<void> {
  const filter = ["--filter", `label=${DATA}=${realPath(resolve(dir))}`];
  const list = async (command: string[], name: string) => {
    const columns = [`{{.${name}}}`, ...[RUN, STARTED_BY].map((label) => `{{.Label "${label}"}}`)];
    const lines = await docker(...command, ...filter, "--format", columns.join("\t"));
    return lines
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split("\t") as [string, string, string])
      .filter(([, run, runner]) => chosen({ [RUN]: run, [STARTED_BY]: runner }))
      .map(([name]) => name);
  };
  await removeContainers(await list(["ps", "--all"], "Names"));
  for (const network of await list(["network", "ls"], "Name")) {
    await docker("network", "rm", network).catch(ifThere("network", network));
  }
}

async function removeContainers(names: string[]): Promise<void> {
  for (const name of names) {
    await docker("rm", "--force", "--volumes", name).catch(ifThere("container", name));
  }
}

/** Lets a removal fail that somebody else has done, or is doing, and waits for that. */
function ifThere(kind: "container" | "network", name: string): (error: Error) => Promise<void> {
  return async (error) => {
    for (let tries = 0; tries < 50; tries++) {
      const there = await docker(kind, "inspect", "--format", "there", name).catch(() => "");
      if (!there) return;
      await sleep(100);
    }
    throw error;
  };
}
