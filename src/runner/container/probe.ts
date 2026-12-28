// Looks at the container it is in from the inside, and prints as JSON what is not as it should be.
// It runs from a copy in the agent image, so it imports nothing but Node. checkContainer starts it.
import { lookup } from "node:dns/promises";
import { readFileSync } from "node:fs";
import { request } from "node:http";
import { connect } from "node:net";

/** What the container should be. The runner knows, and says it as JSON in the one argument. */
export type Expected = {
  user: string;
  env: Record<string, string>;
  /** The folders that are mounted, and whether they can be written. */
  mounts: Record<string, boolean>;
  /** In bytes, and in number. */
  limits: { memory: number; processes: number };
  gate: { host: string; port: number };
  /** Addresses that have to be out of reach, by what they stand for. */
  outOfReach: { name: string; host: string; port: number }[];
  /** What the gate has to refuse. */
  refused: string[];
};

/** Files that Docker mounts in each container. */
const DOCKERS = /^(\/etc\/(resolv\.conf|hostname|hosts)|(\/usr)?\/sbin\/docker-init)$/;
/** Where Docker puts file systems of its own. In /dev more would be a folder that anyone can write. */
const OWN_PLACES = /^\/((proc|sys)(\/.*)?|dev(\/pts)?)$/;
/** What it puts there, by the kind of file system. */
const SYSTEMS = /^(proc|sysfs|cgroup2?|devpts|tmpfs)$/;

function* mountProblems(expected: Expected["mounts"]): Generator<string> {
  const seen = new Set<string>();
  for (const line of readFileSync("/proc/self/mountinfo", "utf8").trim().split("\n")) {
    const [before = "", after = ""] = line.split(" - ");
    const fields = before.split(" ");
    const path = unescaped(fields[4] ?? "");
    const writable = !fields[5]?.split(",").includes("ro");
    seen.add(path);
    const should = path === "/tmp" ? true : path === "/" ? false : expected[path];
    if (should !== undefined) {
      if (writable !== should) yield `${path} can${writable ? "" : "not"} be written`;
    } else if (DOCKERS.test(path) || path === "/dev/mqueue") {
      if (writable) yield `${path} can be written`;
    } else if (!OWN_PLACES.test(path) || !SYSTEMS.test(after.split(" ")[0] ?? "")) {
      yield `${path} is there`;
    }
  }
  for (const path of Object.keys(expected)) if (!seen.has(path)) yield `${path} is missing`;
}

/** Undoes how the kernel writes spaces and the like in a path. */
const unescaped = (path: string) =>
  path.replace(/\\(\d{3})/g, (_, code: string) => String.fromCharCode(Number.parseInt(code, 8)));

function* userProblems(expected: string): Generator<string> {
  const status = Object.fromEntries(
    readFileSync("/proc/self/status", "utf8")
      .split("\n")
      .map((line) => line.split(":\t")),
  ) as Record<string, string>;
  // Each line has the real, the effective, the saved and the file system's id.
  const [uids, gids] = [status.Uid, status.Gid].map((ids) => [...new Set(ids?.split("\t"))]);
  const user = `${uids}:${gids}`;
  if (user !== expected || uids?.includes("0")) yield `it runs as ${user}`;
  const others = (status.Groups ?? "").split(/\s+/).filter((id) => id && !gids?.includes(id));
  if (others.length > 0) yield `it is in the groups ${others.join(", ")}`;
  for (const name of ["CapInh", "CapPrm", "CapEff", "CapBnd", "CapAmb"]) {
    if (!/^0+$/.test(status[name] ?? "")) {
      yield `it has capabilities (${name} ${status[name]})`;
      break;
    }
  }
  if (status.NoNewPrivs !== "1") yield "it can gain privileges";
  if (status.Seccomp !== "2") yield "no system call is refused";
}

/** A limit of another size counts as none: on some computers a container has one by default. */
function* limitProblems(expected: Expected["limits"]): Generator<string> {
  for (const [file, what] of [
    ["memory.max", "memory"],
    ["pids.max", "processes"],
  ] as const) {
    const limit = readFileSync(`/sys/fs/cgroup/${file}`, "utf8").trim();
    if (limit !== `${expected[what]}`) {
      yield `there is no limit on ${what} of ${expected[what]} (${file} is ${limit})`;
    }
  }
}

/** Says no value, because one could be a login. */
function* variableProblems(expected: Expected["env"]): Generator<string> {
  for (const [name, value] of Object.entries(process.env)) {
    if (!Object.hasOwn(expected, name)) yield `it has the variable ${name}`;
    else if (expected[name] !== value) yield `the variable ${name} is not what it should be`;
  }
  for (const name of Object.keys(expected)) {
    if (process.env[name] === undefined) yield `it lacks the variable ${name}`;
  }
}

const PATIENCE = 3000;

/** Whether anything at the address answers. A refusal comes from there too. */
function answers(host: string, port: number): Promise<boolean> {
  return new Promise((done) => {
    const socket = connect({ host, port });
    const end = (answered: boolean) => {
      clearTimeout(timer);
      socket.destroy();
      done(answered);
    };
    const timer = setTimeout(() => end(false), PATIENCE);
    socket.on("connect", () => end(true));
    socket.on("error", ({ code = "" }: NodeJS.ErrnoException) =>
      end(["ECONNREFUSED", "ECONNRESET"].includes(code)),
    );
  });
}

/** The status with which the gate answers a wish to connect to `target`, or none. */
function askGate({ host, port }: Expected["gate"], target: string): Promise<number | undefined> {
  return new Promise((done) => {
    const asked = request({ host, port, method: "CONNECT", path: target, timeout: PATIENCE });
    asked.on("connect", ({ statusCode }, socket) => {
      socket.destroy();
      done(statusCode);
    });
    asked.on("timeout", () => asked.destroy());
    asked.on("error", () => done(undefined));
    asked.end();
  });
}

async function networkProblems({ gate, outOfReach, refused }: Expected): Promise<string[]> {
  // Looking up names is a way out too: the names can say anything.
  const found = lookup("github.com").then(
    () => ["it can look up names outside"],
    () => [],
  );
  const reached = outOfReach.map(async ({ name, host, port }) =>
    (await answers(host, port)) ? [`it reached ${name} (${host}:${port})`] : [],
  );
  const passed = refused.map(async (target) => {
    const status = await askGate(gate, target);
    if (status === 403) return [];
    return [status ? `the gate did not refuse ${target}` : "the gate does not answer"];
  });
  return [...new Set((await Promise.all([found, ...reached, ...passed])).flat())];
}

if (import.meta.main) {
  const expected = JSON.parse(process.argv[2] as string) as Expected;
  const problems = [
    ...mountProblems(expected.mounts),
    ...userProblems(expected.user),
    ...limitProblems(expected.limits),
    ...variableProblems(expected.env),
    ...(await networkProblems(expected)),
  ];
  console.log(JSON.stringify(problems));
}
