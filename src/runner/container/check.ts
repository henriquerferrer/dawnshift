// Tries, before each stage, whether a container is as closed as it should be.
import { networkInterfaces } from "node:os";
import { readSettings } from "../../core/settings.ts";
import { Stuck } from "../loop/machine.ts";
import { readProject } from "../projects/project.ts";
import { type Owner, removeTrial } from "../workspace/folders.ts";
import {
  agentArgs,
  agentEnv,
  closeGate,
  HOSTNAME,
  LIMITS,
  mountsOf,
  openGate,
  type Role,
  startAgent,
  user,
} from "./container.ts";
import { GATE, GATE_PORT } from "./gate.ts";
import type { Expected } from "./probe.ts";

/** How long the check may take. It takes seconds. */
const TIME_LIMIT = 60_000;

/**
 * Opens the run's gate, and runs a fixed script in a container like the one that an agent of this
 * role is about to get in `folder`. Rejects, naming what the script found, when the container is
 * not closed. The run is then stuck. Belongs before each agent stage: nothing is remembered.
 */
export async function checkContainer(
  dir: string,
  run: Owner,
  role: Role,
  folder = "build",
  change = (args: string[]) => args,
): Promise<void> {
  try {
    const script = JSON.stringify(expected(dir, role, folder));
    const args = ["node", "/opt/dawnshift/probe.ts", script] as [string, ...string[]];
    const start = change(agentArgs(dir, run, role, { folder, args }));
    await openGate(dir, run);
    const { status, out, complaint } = await runAgent(start, TIME_LIMIT);
    if (status !== 0) {
      throw new Error(`the check did not run: ${complaint || `ended with ${status}`}`);
    }
    const problems = JSON.parse(out) as string[];
    if (problems.length > 0) throw new Error(problems.join("; "));
  } catch (error) {
    const reason = (error as Error).message;
    throw new Stuck(`the container for the ${role} cannot be used: ${reason}`, { cause: error });
  }
}

function expected(dir: string, role: Role, folder: string): Expected {
  const { port } = readSettings(dir);
  const { allowedHosts } = readProject(dir);
  const mounts = mountsOf(role, folder).map(({ name, writable }) => [`/work/${name}`, writable]);
  const notAllowed = ["example.com", "example.org", "example.net"].filter(
    (host) => !allowedHosts.includes(host),
  );
  const thisComputer = [
    "host.docker.internal",
    "gateway.docker.internal",
    ...Object.values(networkInterfaces())
      .flatMap((addresses) => addresses ?? [])
      .filter(({ family, internal }) => family === "IPv4" && !internal)
      .map(({ address }) => address),
  ];
  return {
    user: user(),
    env: { ...agentEnv(folder), HOSTNAME },
    mounts: Object.fromEntries(mounts),
    limits: { memory: LIMITS.memory * 1024 ** 3, processes: LIMITS.processes },
    gate: { host: GATE, port: GATE_PORT },
    outOfReach: [
      ...thisComputer.map((host) => ({ name: "this computer", host, port })),
      { name: "GitHub", host: "github.com", port: 443 },
      { name: "an address that is not allowed", host: "1.1.1.1", port: 443 },
      { name: "an address that is not allowed", host: "169.254.169.254", port: 80 },
    ],
    refused: [
      ...["github.com", "api.github.com", "api.anthropic.com", "169.254.169.254"],
      ...notAllowed.slice(0, 1),
      "host.docker.internal",
    ].map((host) => `${host}:443`),
  };
}

/** Runs a container without any input, and returns what it prints and the end of its complaints. */
export function runAgent(
  args: string[],
  timeLimit: number,
): Promise<{ status: number | null; out: string; complaint: string }> {
  return new Promise((done, fail) => {
    const child = startAgent(args);
    child.stdin?.end();
    let out = "";
    let complaint = "";
    child.stdout?.setEncoding("utf8").on("data", (text: string) => {
      out += text;
    });
    child.stderr?.setEncoding("utf8").on("data", (text: string) => {
      complaint = (complaint + text).slice(-1000);
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      fail(new Error("the check took too long"));
    }, timeLimit);
    child.on("error", (error) => {
      clearTimeout(timer);
      fail(error);
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      done({ status, out, complaint: complaint.trim() });
    });
  });
}

let lastTrial: Promise<unknown> = Promise.resolve();

/**
 * Runs `fn` with a run 0, which no real run has, and then removes its containers and folders. One at
 * a time, because they share it.
 */
export function withTrial<T>(dir: string, fn: (run: Owner) => Promise<T>): Promise<T> {
  const complain = (error: Error) => console.error(error.message);
  const trial = lastTrial.then(async () => {
    const run: Owner = { id: 0, project_id: readProject(dir).id, started_at: 0 };
    try {
      return await fn(run);
    } finally {
      await closeGate(dir, run).catch(complain);
      await removeTrial(dir, run).catch(complain);
    }
  });
  lastTrial = trial.catch(() => {});
  return trial;
}

/** The check for a run that is about to start, and so has no number yet. */
export function checkBeforeStart(dir: string): Promise<void> {
  return withTrial(dir, (run) => checkContainer(dir, run, "builder"));
}
