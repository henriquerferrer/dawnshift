// What holds in real containers. Needs Docker, and the internet for the one host that is allowed.
import { type ChildProcess, fork, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { homedir, networkInterfaces } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { sendCommand } from "../../core/commands.ts";
import { openDb } from "../../core/db/open.ts";
import { readRun } from "../../core/runs.ts";
import { databasePath } from "../../core/settings.ts";
import { Fixture, gitIn, item } from "../projects/fixture.ts";
import { sendIn, takeOut } from "../workspace/commits.ts";
import { aRun, WorkFixture } from "../workspace/fixture.ts";
import { createReview, createWorkspace } from "../workspace/folders.ts";
import { checkContainer } from "./check.ts";
import {
  agentArgs,
  closeGate,
  inContainer,
  namesOf,
  openGate,
  type Role,
  startAgent,
} from "./container.ts";
import { buildImage, docker, IMAGE } from "./docker.ts";

const TOKEN = `sk-ant-oat01-${"a real one, but not Claude's".replace(/\W/g, "-")}-${Date.now()}`;
const run = aRun();
/** The second leads to an address that is not public, once the stand-in is there. */
const ALLOWED = ["registry.npmjs.org", "private.example.com"];
let fixture: WorkFixture;
/** A program on this computer that agents must not reach, and its port. */
let host: Server;
let port: number;

beforeAll(async () => {
  await buildImage();
  fixture = new WorkFixture();
  fixture.describe({ allowedHosts: ALLOWED });
  writeFileSync(join(fixture.dir, "claude-token"), `${TOKEN}\r\n`);
  host = createServer((socket) => {
    // Who only looks whether it answers can be gone before it has.
    socket.on("error", () => {}).end("the Mac");
  }).listen(0, "0.0.0.0");
  await once(host, "listening");
  port = (host.address() as { port: number }).port;
  fixture.settings({ workDir: fixture.work, port });
  createWorkspace(fixture.dir, run);
  createReview(fixture.dir, run);
}, 900_000);

afterAll(async () => {
  if (!fixture) return;
  await closeGate(fixture.dir, run);
  host.close();
  fixture.remove();
}, 60_000);

beforeEach(() => openGate(fixture.dir, run), 60_000);

/** Collects what a container prints. Rejects when it fails. */
async function output(child: ChildProcess): Promise<string> {
  let out = "";
  let said = "";
  child.stdin?.end();
  child.stdout?.setEncoding("utf8").on("data", (text) => {
    out += text;
  });
  child.stderr?.setEncoding("utf8").on("data", (text) => {
    said += text;
  });
  const [status] = await once(child, "close");
  if (status !== 0) throw new Error(`ended with ${status}: ${out}${said}`);
  return out.trim();
}

const folderOf = (role: Role) => (role === "builder" || role === "fixer" ? "build" : "review-1");
const ROLES: Role[] = ["builder", "fixer", "reviewer", "security_reviewer"];

const as = (role: Role, ...args: [string, ...string[]]) =>
  output(inContainer(fixture.dir, run, role, { folder: folderOf(role), args }));

type Inside = typeof import("./inside.worker.ts");

/** Runs one of the functions in inside.worker.ts in a container of that role. */
const asks = async <Name extends keyof Inside>(
  role: Role,
  name: Name,
  ...args: Parameters<Inside[Name]>
): Promise<Awaited<ReturnType<Inside[Name]>>> => JSON.parse(await as(role, ...program(name, args)));

const INSIDE = readFileSync(new URL("./inside.worker.ts", import.meta.url), "utf8");

const program = (name: keyof Inside, args: unknown[]): [string, ...string[]] => {
  const call = `console.log(JSON.stringify(await ${name}(...${JSON.stringify(args)})));`;
  return ["node", "--input-type=module-typescript", "--eval", `${INSIDE}\n${call}`];
};

const ofThisComputer = Object.values(networkInterfaces())
  .flatMap((all) => all ?? [])
  .filter(({ family, internal }) => family === "IPv4" && !internal)
  .map(({ address }) => address);

test("nothing outside can be reached but an allowed host, through the gate", async () => {
  const targets: [string, number][] = [
    ...["host.docker.internal", ...ofThisComputer].map((name): [string, number] => [name, port]),
    ["github.com", 443],
    ["registry.npmjs.org", 443],
    ["1.1.1.1", 443],
    ["169.254.169.254", 80],
  ];
  expect(await asks("builder", "reach", targets)).toEqual([]);
  // The same question from an ordinary container, so that the answer above means something.
  const ordinary = ["run", "--rm", "--add-host", "host.docker.internal:host-gateway", IMAGE];
  const said = await docker(...ordinary, ...program("reach", [targets]));
  expect(JSON.parse(said)).toEqual(
    expect.arrayContaining(["host.docker.internal", "registry.npmjs.org"]),
  );

  const refused = [
    ...["github.com:443", "api.github.com:443", "api.anthropic.com:443", "example.com:443"],
    ...["169.254.169.254:443", `host.docker.internal:${port}`, `${ofThisComputer[0]}:443`],
    ...["registry.npmjs.org:80", "registry.npmjs.org:22", "registry.npmjs.org", "gate:8080"],
  ];
  expect(await asks("builder", "askGate", refused)).toEqual(refused.map(() => 403));
  expect(await asks("builder", "askGate", ["registry.npmjs.org:443"])).toEqual([200]);
  expect(await as("builder", "npm", "view", "is-number@7.0.0", "version")).toBe("7.0.0");
}, 120_000);

test("an allowed host's servers cannot be used to get to another host", async () => {
  expect(await asks("builder", "openTls", "registry.npmjs.org")).toBe("connected");
  expect(await asks("builder", "openTls", "api.anthropic.com")).toBe("refused");
}, 60_000);

test("an agent sees no other folder of this computer", async () => {
  const others = [homedir(), fixture.root, fixture.dir, resolve("."), "/var/run/docker.sock"];
  for (const role of ROLES) {
    expect(await asks(role, "see", others)).toEqual([]);
    expect(await as(role, "ls", "/work")).toBe(
      folderOf(role) === "build" ? "build\nin\nout" : "in\nreview-1",
    );
  }
}, 60_000);

test.each(ROLES)(
  "a %s writes only in its folders and /tmp, and is not root",
  async (role) => {
    const { could, ids } = await asks(role, "tryToWrite");
    expect(could).toEqual([
      "/tmp",
      `/work/${folderOf(role)}`,
      ...(folderOf(role) === "build" ? ["/work/out"] : []),
    ]);
    expect(ids).toEqual([process.getuid?.(), process.getuid?.()]);
    expect(ids).not.toContain(0);
  },
  60_000,
);

test("commits go in and come back out through the container", async () => {
  const inside = (role: Role) => (of: typeof run, command: Parameters<typeof inContainer>[3]) =>
    inContainer(fixture.dir, of, role, command);
  await sendIn(fixture.dir, run, inside("builder"));
  const commit = "cd repo && echo new > file && git add file && git commit --quiet -m work";
  await as("builder", "sh", "-c", commit);
  const taken = await takeOut(fixture.dir, run, inside("builder"));
  expect(gitIn(fixture.project.checkout, "show", `${taken}:file`)).toBe("new");
  expect(await sendIn(fixture.dir, run, inside("reviewer"), "review-1")).toBe(taken);
  expect(await as("reviewer", "cat", "repo/file")).toBe("new");
  expect(await as("reviewer", "cat", "../in/review.diff")).toContain("+new");
}, 60_000);

test.each(ROLES)(
  "the check passes for a %s",
  async (role) => {
    await checkContainer(fixture.dir, run, role, folderOf(role));
  },
  60_000,
);

const instead = (option: string, value: string) => (args: string[]) =>
  args.map((arg, at) => (args[at - 1] === option ? value : arg));
const without = (option: string, value: string) => (args: string[]) =>
  args.filter(
    (arg, at) =>
      !(arg === option && args[at + 1] === value) && !(arg === value && args[at - 1] === option),
  );
const and = (option: string, value: string) => (args: string[]) => {
  const [first, ...rest] = args as [string, ...string[]];
  return [first, option, value, ...rest];
};

test.each<[string, (args: string[]) => string[], string]>([
  [
    "an extra mount",
    (args) => and("--volume", `${fixture.origin}:/extra`)(args),
    "/extra is there",
  ],
  ["a mount that should be read-only", writable, "/work/in can be written"],
  ["an ordinary network", instead("--network", "bridge"), "it reached this computer"],
  ["names from outside", instead("--network", "bridge"), "it can look up names outside"],
  ["a capability", and("--cap-add", "NET_RAW"), "it has capabilities"],
  ["root", instead("--user", "0:0"), "it runs as 0:0"],
  ["another group", and("--group-add", "0"), "it is in the groups 0"],
  ["shared memory, where anyone can write", without("--ipc", "none"), "/dev/shm is there"],
  ["an extra variable", and("--env", "SECRET=hidden"), "it has the variable SECRET"],
  [
    "a changed variable",
    (args) => args.map((arg) => arg.replace(/^HOME=.*/, "HOME=/tmp")),
    "HOME is not what it should be",
  ],
  ["new privileges", without("--security-opt", "no-new-privileges"), "it can gain privileges"],
  ["a system that can be written", (args) => args.filter((a) => a !== "--read-only"), "/ can be"],
  ["no limit on processes", without("--pids-limit", "2048"), "no limit on processes"],
  // As on GitHub, where a container that is given no limit has one by default.
  ["another limit on processes", instead("--pids-limit", "9000"), "no limit on processes"],
  ["another limit on memory", (args) => args.map((arg) => arg.replace(/^6g$/, "7g")), "on memory"],
])(
  "the check fails with %s, and says so",
  async (_, change, reason) => {
    const checked = checkContainer(fixture.dir, run, "builder", "build", change);
    await expect(checked).rejects.toThrow(reason);
    await expect(checked).rejects.not.toThrow("hidden");
  },
  60_000,
);

function writable(args: string[]): string[] {
  return args.map((arg) => arg.replace("dst=/work/in,readonly", "dst=/work/in"));
}

test("a stage's gate follows projects.json, and is kept while that stays the same", async () => {
  const id = () => docker("inspect", "--format", "{{.Id}}", namesOf(run).gate);
  const before = await id();
  await openGate(fixture.dir, run);
  expect(await id()).toBe(before);
  fixture.describe({ allowedHosts: ["example.com"] });
  await openGate(fixture.dir, run);
  expect(await id()).not.toBe(before);
  const hosts = ["example.com:443", "registry.npmjs.org:443"];
  expect(await asks("builder", "askGate", hosts)).toEqual([200, 403]);
  fixture.describe({ allowedHosts: ALLOWED });
}, 60_000);

test("a network that has an address of this computer on it is not used", async () => {
  await closeGate(fixture.dir, run);
  const label = `dawnshift.data=${fixture.dir}`;
  const { inner } = namesOf(run);
  const own = `dawnshift.runner=${inner.split("-")[1]}`;
  // As a version of Docker makes it that does not know the option.
  const labels = ["--label", label, "--label", own, "--label", "dawnshift.run=1"];
  await docker("network", "create", "--internal", ...labels, inner);
  await expect(openGate(fixture.dir, run)).rejects.toThrow("cannot keep a network apart");
  await closeGate(fixture.dir, run);
}, 60_000);

test("a login that cannot be one is not repeated in the reason", async () => {
  const path = join(fixture.dir, "claude-token");
  const good = readFileSync(path);
  writeFileSync(path, "two words\n");
  try {
    const opened = openGate(fixture.dir, run);
    await expect(opened).rejects.toThrow("did not start: the Claude login is not one word");
    await expect(opened).rejects.not.toThrow("two words");
  } finally {
    writeFileSync(path, good);
  }
}, 60_000);

test.each([
  ["killed", "SIGKILL", "exec sleep 600"],
  ["told to end, which its program ignores", "SIGTERM", "trap '' TERM; while :; do sleep 1; done"],
] as const)(
  "a container goes when its process is %s",
  async (_, signal, script) => {
    const command = { folder: "build", args: ["sh", "-c", script] as [string, ...string[]] };
    const args = agentArgs(fixture.dir, run, "builder", command);
    const name = args[args.indexOf("--name") + 1] as string;
    const child = startAgent(args);
    const there = () => docker("ps", "--all", "--quiet", "--filter", `name=${name}`);
    await expect.poll(there, { timeout: 20_000 }).not.toBe("");
    child.kill(signal);
    await expect.poll(there, { timeout: 30_000 }).toBe("");
  },
  60_000,
);

/** Opens the gate with a stand-in for Claude's servers behind it. */
async function withStandIn(): Promise<{ name: string; requests: () => Promise<Seen[]> }> {
  const { gate, out } = namesOf(run);
  const tls = join(fixture.root, "tls");
  const name = `${gate}-stand-in`;
  mkdirSync(tls);
  const user = `${process.getuid?.()}:${process.getgid?.()}`;
  await docker(
    ...["run", "--rm", "--user", user, "--volume", `${tls}:/tls`, IMAGE],
    ...["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2"],
    ...["-subj", "/CN=api.anthropic.com", "-addext", "subjectAltName=DNS:api.anthropic.com"],
    ...["-keyout", "/tls/key.pem", "-out", "/tls/cert.pem"],
  );
  await openGate(fixture.dir, run, (args) => [
    args[0] as string,
    ...["--volume", `${tls}:/tls:ro`, "--env", "NODE_EXTRA_CA_CERTS=/tls/cert.pem"],
    ...args.slice(1),
  ]);
  const program = resolve("src/runner/container/standin.worker.ts");
  await docker(
    ...["run", "--detach", "--name", name, "--network", out],
    ...["--network-alias", "api.anthropic.com", "--network-alias", ALLOWED[1] as string],
    ...["--volume", `${tls}:/tls:ro`],
    ...["--volume", `${program}:/standin.ts:ro`, IMAGE, "node", "/standin.ts"],
  );
  const lines = async () => (await docker("logs", name)).split("\n").filter(Boolean);
  await expect.poll(lines, { timeout: 20_000 }).toContain("ready");
  const requests = async () => (await lines()).slice(1).map((line) => JSON.parse(line) as Seen);
  return { name, requests };
}

type Seen = { method: string; url: string; headers: Record<string, string>; body: unknown };

test("requests to Claude get the real login, and it is nowhere the agent can look", async () => {
  await closeGate(fixture.dir, run);
  const { name, requests } = await withStandIn();
  try {
    // With an answer that comes in parts, as Claude writes it.
    const own = { "x-api-key": "own", "anthropic-beta": "a,b", cookie: "c=1" };
    const [answer] = await asks("builder", "send", [{ init: { headers: own } }]);
    expect(answer).toMatchObject({ status: 200, text: expect.stringContaining("pong") });
    expect(answer?.took).toBeGreaterThan(500);
    const [seen, ...more] = await requests();
    expect(more).toEqual([]);
    expect(seen).toMatchObject({
      method: "POST",
      url: "/v1/messages?beta=true",
      headers: { authorization: `Bearer ${TOKEN}`, host: "api.anthropic.com" },
      body: { messages: [] },
    });
    expect(seen?.headers["anthropic-beta"]).toBe("a,b");
    expect(seen?.headers).not.toHaveProperty("x-api-key");
    expect(seen?.headers).not.toHaveProperty("cookie");

    // Claude Code itself, as the image has it.
    const claude = ["claude", "-p", "ping", "--dangerously-skip-permissions"] as const;
    expect(await as("builder", ...claude)).toBe("pong");
    const count = (await requests()).length;
    expect(count).toBeGreaterThan(1);

    const body = (json: unknown) => ({ init: { body: JSON.stringify(json) } });
    const tool = (type: string) => body({ messages: [], tools: [{ type, name: "x" }] });
    const picture = { type: "image", source: { type: "url", url: "https://example.com/a.png" } };
    const refused = [
      { path: "/v1/models", init: { method: "GET", body: null } },
      { path: "/v1/files" },
      { path: "/v1/messages/batches" },
      { path: "/v1/messages/../files" },
      { path: "/v1/messages?beta=false" },
      { init: { method: "PUT" } },
      { init: { headers: { authorization: "Bearer own" } } },
      { init: { headers: { authorization: "", "x-api-key": "own" } } },
      { init: { body: "no JSON" } },
      tool("web_search_20260318"),
      tool("web_fetch_20260318"),
      tool("code_execution_20260521"),
      body({ messages: [], mcp_servers: [{ type: "url", url: "https://example.com" }] }),
      body({ messages: [{ role: "user", content: [picture] }] }),
    ];
    const answers = await asks("builder", "send", refused);
    expect(answers.map(({ status }) => status)).toEqual([
      ...[403, 403, 403, 403, 403, 403],
      ...[401, 401],
      ...[400, 400, 400, 400, 400, 400],
    ]);
    // Another host, in the two places where HTTP has it.
    expect(await asks("builder", "askOtherHosts")).toEqual([403, 403]);
    expect(await requests()).toHaveLength(count);

    // The words to look for are given backwards, so that the search does not find itself.
    // One file has the token in each form, so that the search is known to find them.
    const encoded = ["", "x", "xx"].map((before) => btoa(`${before}${TOKEN} and more`));
    writeFileSync(fixture.in("build/home/planted"), [TOKEN, ...encoded].join("\n"));
    const words = ["HOME=/work/build/home", ...traces(TOKEN)];
    const backwards = words.map((text) => [...text].reverse().join(""));
    const [files, ...found] = await asks("builder", "search", backwards);
    expect(files, "it looks in /proc").toContain("/proc/self/environ");
    expect(found).toEqual(traces(TOKEN).map(() => ["/work/build/home/planted"]));

    expect(await asks("builder", "askGate", ["private.example.com:443"])).toEqual([403]);
    const { gate, inner, out } = namesOf(run);
    const told = [
      ...spawnSync("docker", ["logs", gate], { encoding: "utf8" }).output,
      await docker("inspect", gate, inner, out),
      JSON.stringify(agentArgs(fixture.dir, run, "builder", { folder: "build", args: ["true"] })),
    ].join("\n");
    expect(told).toContain("its address is not a public one");
    for (const trace of traces(TOKEN)) expect(told).not.toContain(trace);
  } finally {
    await docker("rm", "--force", "--volumes", name);
  }
}, 180_000);

/** The token as written, and what stays the same of it wherever it stands in a base64 text. */
function traces(token: string): string[] {
  const encoded = [0, 1, 2].map((before) =>
    Buffer.from("x".repeat(before) + token)
      .toString("base64")
      .slice(before === 0 ? 0 : 4, -4),
  );
  return [token, ...encoded];
}

test("after the runner is killed, the next one leaves nothing of it, and keeps its own", async () => {
  const project = new Fixture();
  project.commit(item("F1.1"));
  const settings = { workDir: join(project.root, "work") };
  writeFileSync(join(project.dir, "settings.json"), JSON.stringify(settings));
  writeFileSync(join(project.dir, "claude-token"), TOKEN);
  const db = openDb(databasePath(project.dir), "normal");
  const launch = () =>
    fork(new URL("./killed.worker.ts", import.meta.url), [project.dir], { execArgv: [] });
  const label = `label=dawnshift.data=${project.dir}`;
  const names = async () => {
    const containers = await docker("ps", "--all", "--filter", label, "--format", "{{.Names}}");
    const networks = await docker("network", "ls", "--filter", label, "--format", "{{.Name}}");
    return `${containers}\n${networks}`.split("\n").filter(Boolean);
  };
  let runner = launch();
  try {
    sendCommand(db, "start", { projectId: "example", featureId: "F1.1" });
    await once(runner, "message");
    const old = await names();
    expect(old).toHaveLength(4);
    runner.kill("SIGKILL");
    await once(runner, "exit");
    expect(await names()).toEqual(old);

    runner = launch();
    await once(runner, "message");
    await expect.poll(names, { timeout: 30_000 }).toHaveLength(4);
    for (const name of await names()) expect(old).not.toContain(name);

    // Once the stage has ended, nothing but the start of the next runner removes them.
    runner.send({ kind: "stuck", reason: "for this test" });
    await expect.poll(() => readRun(db, 1)?.run.status, { timeout: 30_000 }).toBe("stuck");
    runner.kill("SIGKILL");
    await once(runner, "exit");
    expect(await names()).toHaveLength(4);
    runner = launch();
    await expect.poll(names, { timeout: 30_000 }).toEqual([]);
    sendCommand(db, "retry", { id: 1 });
    await once(runner, "message");
    expect(await names()).toHaveLength(4);

    // A run that has ended keeps none.
    sendCommand(db, "stop", { id: 1 });
    runner.kill("SIGKILL");
    await once(runner, "exit");
    runner = launch();
    await expect.poll(names, { timeout: 30_000 }).toEqual([]);
  } finally {
    runner.kill("SIGKILL");
    db.close();
    await docker("ps", "--all", "--quiet", "--filter", label).then(async (ids) => {
      if (ids) await docker("rm", "--force", ...ids.split("\n"));
    });
    project.remove();
  }
}, 180_000);
