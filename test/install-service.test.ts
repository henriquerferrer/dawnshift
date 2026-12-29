// `install-service` with stand-ins for the programs of a Mac. The app and the runner are the real
// ones, from a copy of the project, and the tests go on from each other.
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  globSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { platform } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { freePort } from "../e2e/app.ts";
import { readAnswer, sendCommand } from "../src/core/commands.ts";
import { type Db, openDb } from "../src/core/db/open.ts";
import { runnerAlive } from "../src/core/runner-status.ts";
import { readRun } from "../src/core/runs.ts";
import { databasePath, logPath } from "../src/core/settings.ts";
import { Fixture, gitIn, item } from "../src/runner/projects/fixture.ts";
import { copyProject } from "./build.ts";
import { launchdFileOf, Mac } from "./mac.ts";

const TOKEN = "sk-ant-oat01-typed-by-the-owner";
const PROMPT = "it is not shown";
/** Enough for a program to start on a busy machine. */
const PATIENCE = 30_000;
const INSTALL = "bash scripts/install-service.sh";

let copy: string;
let caduceus: Fixture;
let mac: Mac;
let port: number;
let first: Awaited<ReturnType<Mac["terminal"]>>;

const inData = (name: string) => join(mac.dataDir, name);
const domain = `gui/${process.getuid?.()}`;

beforeAll(async () => {
  copy = copyProject();
  for (const name of ["agents", "vendor", "justfile"]) {
    cpSync(name, join(copy, name), { recursive: true });
  }
  caduceus = new Fixture();
  caduceus.commit(item("F1.1"));
  const described = JSON.parse(readFileSync("scripts/caduceus.json", "utf8"));
  const project = { ...described, repo: caduceus.origin };
  writeFileSync(join(copy, "scripts/caduceus.json"), JSON.stringify(project));
  // The version that both programs report is a commit.
  gitIn(copy, "init", "--quiet");
  gitIn(copy, "add", "package.json");
  gitIn(copy, "commit", "--quiet", "--message", "a copy");

  mac = new Mac();
  port = await freePort();
  // Agents would otherwise work in a folder of whoever runs the tests.
  mkdirSync(mac.dataDir);
  chmodSync(mac.dataDir, 0o755);
  writeFileSync(inData("settings.json"), JSON.stringify({ port, model: "sonnet" }));
  first = await mac.terminal(copy, INSTALL, PROMPT, TOKEN);
}, 300_000);

afterAll(() => {
  mac?.remove();
  caduceus?.remove();
  if (copy) rmSync(copy, { recursive: true });
});

/** The status that the app gives to whoever asks for this address, or 0 when it does not answer. */
function health(host = "mini.example.ts.net"): Promise<number> {
  return new Promise((done) => {
    request({ host: "127.0.0.1", port, path: "/api/health", headers: { host } }, (response) => {
      response.resume();
      done(response.statusCode ?? 0);
    })
      .on("error", () => done(0))
      .end();
  });
}
const appAnswers = () => expect.poll(() => health(), { timeout: PATIENCE }).toBe(200);

async function withDb<T>(fn: (db: Db) => T | Promise<T>): Promise<T> {
  const db = openDb(databasePath(mac.dataDir), "normal");
  try {
    return await fn(db);
  } finally {
    db.close();
  }
}

test("a first install runs through, and starts two services as its last step", () => {
  expect(first.output).toContain("dawnshift doctor");
  expect(Object.keys(mac.services).sort()).toEqual(["dawnshift.app", "dawnshift.runner"]);
  // This one only asks whether somebody is logged in.
  const calls = mac.calls.filter((call) => call !== `launchctl print ${domain}`);
  const at = (call: string) => calls.findIndex((made) => made.startsWith(call));
  const order = ["pnpm install", "just build", "just agent-image", "tailscale serve --bg"].map(at);
  expect(order.every((place) => place >= 0)).toBe(true);
  expect(Math.max(...order)).toBeLessThan(at("launchctl"));
  expect(calls.slice(at("launchctl")).every((call) => call.startsWith("launchctl "))).toBe(true);
});

test("the token is asked for without showing it, and only its file has it", async () => {
  expect(first.typed).toBe(true);
  expect(first.output).not.toContain(TOKEN);
  expect(readFileSync(inData("claude-token"), "utf8").trim()).toBe(TOKEN);
  expect(statSync(inData("claude-token")).mode & 0o777).toBe(0o600);
  expect(statSync(mac.dataDir).mode & 0o777).toBe(0o700);
  await appAnswers();
  const files = mac.files();
  for (const name of [
    ".dawnshift/logs/app.log",
    ".dawnshift/logs/runner.log",
    "Library/LaunchAgents/dawnshift.app.plist",
    "Library/LaunchAgents/dawnshift.runner.plist",
  ]) {
    expect([...files.keys()]).toContain(name);
  }
  const holding = [...files].filter(([, text]) => text.includes(TOKEN)).map(([path]) => path);
  expect(holding).toEqual([".dawnshift/claude-token"]);
  expect(mac.calls.join("\n")).not.toContain(TOKEN);
});

test("the address is saved before either service starts, and the app answers there without a restart", async () => {
  const origin = "https://mini.example.ts.net";
  expect(JSON.parse(readFileSync(inData("settings.json"), "utf8"))).toEqual({
    port,
    model: "sonnet",
    origin,
  });
  for (const { settings } of Object.values(mac.services)) {
    expect(JSON.parse(settings)).toMatchObject({ origin });
  }
  await appAnswers();
  expect(await health(`127.0.0.1:${port}`)).toBe(403);
  expect(mac.calls).toContain(`tailscale serve --bg ${port}`);
  expect(mac.calls.filter((call) => call.startsWith("launchctl kickstart"))).toEqual([]);
});

test("each launchd file starts one program again whenever it ends, with the service's own PATH", () => {
  const programs = { app: "scripts/start-app.ts", runner: "src/runner/main.ts" } as const;
  for (const [name, program] of Object.entries(programs) as ["app" | "runner", string][]) {
    const path = join(mac.home, `Library/LaunchAgents/dawnshift.${name}.plist`);
    const file = launchdFileOf(path);
    expect(file).toMatchObject({
      label: `dawnshift.${name}`,
      program: [expect.stringMatching(/node$/), join(copy, program)],
      cwd: copy,
      log: logPath(mac.dataDir, name),
      errors: logPath(mac.dataDir, name),
      isKeptAlive: true,
    });
    expect(file.env).toMatchObject({
      PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
      DAWNSHIFT_DATA_DIR: mac.dataDir,
    });
    if (platform() === "darwin") execFileSync("plutil", ["-lint", path]);
  }
});

test("the project is set up with the hosts that its agents may reach, and has a clone", () => {
  expect(JSON.parse(readFileSync(inData("projects.json"), "utf8"))).toEqual([
    {
      id: "caduceus",
      name: "Caduceus",
      repo: caduceus.origin,
      defaultBranch: "main",
      checkout: "checkouts/caduceus",
      allowedHosts: ["proxy.golang.org", "storage.googleapis.com", "registry.npmjs.org"],
      tools: ["git", "just", "go", "gcc"],
    },
  ]);
  expect(existsSync(inData("checkouts/caduceus/roadmap/F1.1.md"))).toBe(true);
});

test("dawnshift is on the PATH of a new terminal, and works from any folder", async () => {
  const shell = `. "$HOME/.zprofile"; cd /; dawnshift devices`;
  const { output, status } = await mac.run("/", "/bin/sh", "-c", shell);
  expect({ output, status }).toEqual({ output: "No device is paired.\n", status: 0 });
});

test("installing again leaves two services, one clone and an unchanged projects.json, and asks for nothing", async () => {
  const kept = [
    ".dawnshift/projects.json",
    ".dawnshift/settings.json",
    ".dawnshift/claude-token",
    ".zprofile",
  ];
  const before = mac.files();
  const marker = inData("checkouts/caduceus/.git/marker");
  writeFileSync(marker, "");
  const pids = Object.values(mac.services).map(({ pid }) => pid);

  const again = await mac.terminal(copy, INSTALL, PROMPT, "another");
  expect(again.typed).toBe(false);
  expect(again.output).toContain("dawnshift doctor");
  expect(Object.keys(mac.services).sort()).toEqual(["dawnshift.app", "dawnshift.runner"]);
  // The first ones were taken away, and not left beside the new ones.
  for (const pid of pids) expect(() => process.kill(pid, 0)).toThrow();
  const after = mac.files();
  for (const name of kept) expect(after.get(name), name).toBe(before.get(name));
  expect(existsSync(marker)).toBe(true);
  expect(globSync("checkouts/*", { cwd: mac.dataDir })).toEqual(["checkouts/caduceus"]);
  expect(globSync("*", { cwd: join(mac.home, "Library/LaunchAgents") })).toHaveLength(2);
  await appAnswers();
}, 120_000);

test("doctor says what the services lack, and never the token", async () => {
  await withDb((db) => expect.poll(() => runnerAlive(db), { timeout: PATIENCE }).toBe(true));
  const command = join(mac.home, ".local/bin/dawnshift");
  const { output, status } = await mac.run("/", command, "doctor");
  expect(output).toMatch(/ok +The app: /);
  expect(output).toMatch(/ok +The runner: /);
  expect(output).toMatch(/FAILED +Docker: Docker is not running/);
  expect(output).toMatch(/ok +The Claude token: /);
  expect(status).toBe(1);
  expect(output).not.toContain(TOKEN);
  expect(readFileSync(logPath(mac.dataDir, "runner"), "utf8")).not.toContain(TOKEN);
}, 120_000);

const running = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

test("restarting the app during a run leaves the runner and the stage's process alone", async () => {
  const plist = join(mac.home, "Library/LaunchAgents/dawnshift.runner.plist");
  const text = readFileSync(plist, "utf8");
  const scripted = text.replace(
    join(copy, "src/runner/main.ts"),
    resolve("test/scripted-run.worker.ts"),
  );
  expect(scripted).not.toBe(text);
  writeFileSync(plist, scripted);
  await mac.run("/", "launchctl", "bootout", `${domain}/dawnshift.runner`);
  await mac.run("/", "launchctl", "bootstrap", domain, plist);

  await withDb(async (db) => {
    const start = sendCommand(db, "start", { projectId: "caduceus", featureId: "F1.1" });
    await expect
      .poll(() => readAnswer(db, start), { timeout: PATIENCE })
      .toEqual({ ok: true, result: expect.anything() });
    const pid = () =>
      Number(existsSync(inData("stage.pid")) && readFileSync(inData("stage.pid"), "utf8"));
    await expect.poll(pid, { timeout: PATIENCE }).toBeGreaterThan(0);
    const stage = pid();
    const before = mac.services;
    const run = readRun(db, 1);

    await mac.run("/", "launchctl", "kickstart", "-k", `${domain}/dawnshift.app`);
    const after = mac.services;
    expect(after["dawnshift.app"]?.pid).not.toBe(before["dawnshift.app"]?.pid);
    expect(running(before["dawnshift.app"]?.pid as number)).toBe(false);
    await appAnswers();

    expect(after["dawnshift.runner"]).toEqual(before["dawnshift.runner"]);
    expect(running(after["dawnshift.runner"]?.pid as number)).toBe(true);
    expect([running(stage), pid()]).toEqual([true, stage]);
    expect(run?.run.status).toBe("running");
    expect(readRun(db, 1)).toEqual(run);

    // And the other way round.
    await mac.run("/", "launchctl", "kickstart", "-k", `${domain}/dawnshift.runner`);
    expect(mac.services["dawnshift.app"]).toEqual(after["dawnshift.app"]);
    expect(await health()).toBe(200);
  });
}, 120_000);

test("a dry run prints the launchd files and the commands, and does nothing", async () => {
  const other = new Mac();
  try {
    const { output, status } = await other.run(
      copy,
      "bash",
      "scripts/install-service.sh",
      "--dry-run",
    );
    expect(status, output).toBe(0);
    for (const line of [
      "$ pnpm install --frozen-lockfile",
      "$ just build",
      "$ just agent-image",
      "$ tailscale serve --bg 7788",
      `$ launchctl bootstrap ${domain} ${other.home}/Library/LaunchAgents/dawnshift.app.plist`,
      `$ launchctl bootstrap ${domain} ${other.home}/Library/LaunchAgents/dawnshift.runner.plist`,
      "<string>dawnshift.app</string>",
      "<string>dawnshift.runner</string>",
    ]) {
      expect(output).toContain(line);
    }
    expect(output.match(/<\/plist>/g)).toHaveLength(2);
    expect(other.calls).toEqual([]);
    expect([...other.files().keys()]).toEqual([]);
    expect(existsSync(other.dataDir)).toBe(false);
  } finally {
    other.remove();
  }
}, 60_000);

test.each<[string, (mac: Mac) => void, string]>([
  ["a program that is missing", (mac) => mac.uninstall("tailscale"), "tailscale"],
  ["a login over ssh alone", (mac) => mac.logOut(), "not over ssh"],
  [
    "an address that serves something else",
    (mac) => mac.serve("http://127.0.0.1:3000"),
    "http://127.0.0.1:3000",
  ],
  ["a token that is no token", (mac) => rmSync(join(mac.dataDir, "claude-token")), "not one word"],
])(
  "%s is said, and no service is started",
  async (_, spoil, says) => {
    const other = new Mac();
    try {
      mkdirSync(other.dataDir);
      writeFileSync(join(other.dataDir, "claude-token"), TOKEN);
      spoil(other);
      const { output } = await other.terminal(copy, INSTALL, PROMPT, "two words");
      expect(output).toContain(says);
      expect(output).not.toContain("    at ");
      expect(other.services).toEqual({});
      expect(globSync("Library/LaunchAgents/*", { cwd: other.home })).toEqual([]);
    } finally {
      other.remove();
    }
  },
  60_000,
);

test("a clone that is still empty is tried again by the next install, and no service is started", async () => {
  const other = new Mac();
  try {
    mkdirSync(other.dataDir);
    const inOther = (name: string) => join(other.dataDir, name);
    const described = JSON.parse(readFileSync(inData("projects.json"), "utf8"));
    const projects = [{ ...described[0], repo: join(other.root, "nowhere") }];
    writeFileSync(inOther("projects.json"), JSON.stringify(projects));
    writeFileSync(inOther("claude-token"), TOKEN);
    writeFileSync(inOther("settings.json"), JSON.stringify({ port: await freePort() }));
    for (const time of ["first", "second"]) {
      const { output } = await other.run(copy, "bash", "scripts/install-service.sh");
      expect(existsSync(inOther("checkouts/caduceus/.git")), time).toBe(true);
      expect(output, time).toContain("git fetch: ");
      expect(other.services, time).toEqual({});
    }
  } finally {
    other.remove();
  }
}, 120_000);

test("no script turns on public access", () => {
  const files = [...globSync("{scripts,src}/**/*.{sh,ts,tsx,json}"), "justfile"];
  expect(files).toContain("scripts/install-service.sh");
  expect(files.filter((file) => /funnel/i.test(readFileSync(file, "utf8")))).toEqual([]);
});
