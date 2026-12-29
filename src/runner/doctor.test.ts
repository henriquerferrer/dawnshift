import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { userInfo } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { Diagnosis } from "../core/contract.ts";
import { checkUp, type Parts } from "./doctor.ts";
import { MergeFixture } from "./merge/fixture.ts";
import { withFreshCheckout } from "./projects/checkout.ts";
import { gitIn } from "./projects/fixture.ts";

const TOKEN = "sk-ant-oat01-a-token-that-nobody-may-see";
const ORIGIN = "https://mini.example.ts.net";
const HEALTH = { ok: true, version: "0.0.0+abc", schema: 7 };
const GB = 1024 ** 3;

let fixture: MergeFixture;
/** The folder in which the service finds its programs. */
let service: string;
let parts: Parts;

beforeEach(async () => {
  fixture = new MergeFixture();
  fixture.describe({ tools: ["go", "just"] });
  await withFreshCheckout(fixture.project, () => {});
  service = join(fixture.root, "service");
  mkdirSync(service);
  program("git", 'echo "git version 2.50.1 (Apple Git-155)"');
  program("jq", "echo jq-1.7.1");
  gh("--allow-escape-sequences");
  program("pmset", "echo ' standby              1'; echo ' sleep                0'");
  program("defaults", `echo '${userInfo().username}'`);
  writeFileSync(join(fixture.dir, "claude-token"), `${TOKEN}\n`, { mode: 0o600 });
  settings({ origin: ORIGIN, workDir: join(fixture.root, "work") });
  const dockerSettings = join(fixture.root, "settings-store.json");
  writeFileSync(dockerSettings, JSON.stringify({ AutoStart: true }));
  parts = {
    path: service,
    programs: { ...fixture.programs, gh: join(service, "gh") },
    docker: async (command) => (command === "info" ? "Docker Desktop" : "33d3b6edcf98"),
    dockerSettings,
    dockerSettingsWait: 20_000,
    checkRole: async () => {},
    missingTools: async () => [],
    askClaude: async () => "answered",
    fetch: async () => Response.json(HEALTH),
    freeSpace: async () => 100 * GB,
  };
});

afterEach(() => fixture.remove());

function program(name: string, script: string, folder = service): void {
  writeFileSync(join(folder, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
}

/** A `gh` that knows these options of `gh api`, and asks the stand-in for GitHub about the rest. */
function gh(options: string): void {
  program(
    "gh",
    `if [ "$1 $2" = "api --help" ]; then echo '${options}'; exit; fi\nexec '${fixture.programs.gh}' "$@"`,
  );
}

const settings = (settings: object) =>
  writeFileSync(join(fixture.dir, "settings.json"), JSON.stringify(settings));

const states = (all: Diagnosis[]) => Object.fromEntries(all.map((one) => [one.name, one.state]));
const named = (all: Diagnosis[], name: string) => all.find((one) => one.name === name);

const NAMES = [
  "git",
  "gh",
  "jq",
  "The project",
  "The GitHub login",
  "Access to the project",
  "Docker",
  "Docker at login",
  "The agent image",
  "The Claude token",
  "The container of a builder",
  "The container of a fixer",
  "The container of a reviewer",
  "The container of a security reviewer",
  "The project's tools",
  "A question to Claude",
  "The address",
  "Sleep",
  "After a power cut",
  "Disk space",
];

test("a computer that has what Dawnshift needs passes each check", async () => {
  const all = await checkUp(fixture.dir, parts);
  expect(all.map(({ name }) => name)).toEqual(NAMES);
  expect(all.filter(({ state }) => state !== "ok")).toEqual([]);
  expect(all.every(({ fix }) => fix === null)).toBe(true);
});

const fails = (reason: string) => async () => {
  throw new Error(reason);
};

/** What is wrong, the check that finds it, what that says, and how to fix it. */
const TROUBLES: [string, () => void, string, string, string][] = [
  ["no git", () => rmSync(join(service, "git")), "git", "not in /", "brew install git"],
  [
    "a git that is too old",
    () => program("git", "echo git version 2.39.5"),
    "git",
    "2.39",
    "brew install git",
  ],
  [
    "a git that only asks for Apple's tools",
    () => program("git", "echo 'xcode-select: note: No developer tools were found.' >&2; exit 1"),
    "git",
    "No developer tools",
    "brew install git",
  ],
  ["no gh", () => rmSync(join(service, "gh")), "gh", "not in", "brew install gh"],
  ["a gh that is too old", () => gh("--jq"), "gh", "too old", "brew upgrade gh"],
  ["no jq", () => rmSync(join(service, "jq")), "jq", "not in", "brew install jq"],
  [
    "no projects.json",
    () => rmSync(join(fixture.dir, "projects.json")),
    "The project",
    "projects.json",
    "just install-service",
  ],
  [
    "no clone of the project",
    () => rmSync(fixture.project.checkout, { recursive: true }),
    "The project",
    "clone",
    "just install-service",
  ],
  [
    "a clone whose first download failed",
    () => {
      rmSync(fixture.project.checkout, { recursive: true });
      mkdirSync(fixture.project.checkout);
      gitIn(fixture.project.checkout, "init", "--quiet");
    },
    "The project",
    "empty",
    "just install-service",
  ],
  [
    "no login for GitHub",
    () => program("gh", `[ "$1" = api ] && echo --allow-escape-sequences && exit; exit 1`),
    "The GitHub login",
    "no login",
    "gh auth login",
  ],
  [
    "an account that may only read",
    () =>
      fixture.onGitHub((github) => {
        github.readOnly = true;
      }),
    "Access to the project",
    "may not push",
    "gh auth login",
  ],
  [
    "a project that GitHub does not show",
    () =>
      fixture.onGitHub((github) => {
        github.down = true;
      }),
    "Access to the project",
    "502",
    "gh auth login",
  ],
  [
    "Docker that is not running",
    () => Object.assign(parts, { docker: fails("Docker is not running") }),
    "Docker",
    "Docker is not running",
    "open Docker Desktop",
  ],
  [
    "a Docker that is off, of a version whose `docker info` ends well all the same",
    () =>
      Object.assign(parts, {
        docker: async (command: string) => (command === "info" ? "" : "33d3b6edcf98"),
      }),
    "Docker",
    "Docker is not running",
    "open Docker Desktop",
  ],
  [
    "no Docker",
    () => Object.assign(parts, { docker: fails("Docker is not installed") }),
    "Docker",
    "Docker is not installed",
    "install Docker Desktop",
  ],
  [
    "Docker that does not start at login",
    () => writeFileSync(parts.dockerSettings, '{"AutoStart":false}'),
    "Docker at login",
    "does not start",
    "Settings > General",
  ],
  [
    "Docker whose settings were never changed",
    () => writeFileSync(parts.dockerSettings, "{}"),
    "Docker at login",
    "does not start",
    "Settings > General",
  ],
  [
    "no agent image",
    () =>
      Object.assign(parts, {
        docker: async (command: string) => (command === "info" ? "Docker Desktop" : ""),
      }),
    "The agent image",
    "missing",
    "just agent-image",
  ],
  [
    "no Claude token",
    () => rmSync(join(fixture.dir, "claude-token")),
    "The Claude token",
    "no Claude token",
    "just install-service",
  ],
  [
    "an empty token",
    () => writeFileSync(join(fixture.dir, "claude-token"), "\n"),
    "The Claude token",
    "one word",
    "just install-service",
  ],
  [
    "a token that others can read",
    () => chmodSync(join(fixture.dir, "claude-token"), 0o644),
    "The Claude token",
    "others",
    "chmod 600",
  ],
  [
    "a reviewer's container that is not closed",
    () =>
      Object.assign(parts, {
        checkRole: async (_: string, role: string) => {
          if (role === "reviewer") throw new Error("it reached GitHub (github.com:443)");
        },
      }),
    "The container of a reviewer",
    "it reached GitHub",
    "Docker",
  ],
  [
    "an image without a tool of the project",
    () => Object.assign(parts, { missingTools: async () => ["go"] }),
    "The project's tools",
    "go",
    "agents/Dockerfile",
  ],
  [
    "a login that Claude refuses",
    () => Object.assign(parts, { askClaude: fails("Failed to authenticate") }),
    "A question to Claude",
    "Failed to authenticate",
    "claude setup-token",
  ],
  [
    "settings without an address",
    () => settings({ workDir: join(fixture.root, "work") }),
    "The address",
    "origin",
    "just install-service",
  ],
  [
    "an address without a certificate",
    () => settings({ origin: "http://mini.example.ts.net" }),
    "The address",
    "certificate",
    "just install-service",
  ],
  [
    "an address that answers without the app",
    () => Object.assign(parts, { fetch: async () => new Response("", { status: 502 }) }),
    "The address",
    "502",
    "just install-service",
  ],
  [
    "an address with something else behind it",
    () => Object.assign(parts, { fetch: async () => Response.json({ hello: "world" }) }),
    "The address",
    "not Dawnshift",
    "just install-service",
  ],
  [
    "an address that leads nowhere",
    () =>
      Object.assign(parts, {
        fetch: async () => {
          throw new TypeError("fetch failed", { cause: new Error("getaddrinfo ENOTFOUND mini") });
        },
      }),
    "The address",
    "ENOTFOUND",
    "Tailscale",
  ],
  [
    "a Mac that falls asleep",
    () => program("pmset", "echo ' sleep                1 (sleep prevented by caffeinate)'"),
    "Sleep",
    "after 1 minute",
    "sudo pmset -a sleep 0",
  ],
  [
    "a full disk",
    () => Object.assign(parts, { freeSpace: async () => 3 * GB }),
    "Disk space",
    "3 GB",
    "20 GB",
  ],
];

test.each(TROUBLES)(
  "%s is a failure that says how to fix it",
  async (_, spoil, name, says, fix) => {
    spoil();
    const all = await checkUp(fixture.dir, parts);
    const found = named(all, name);
    expect(found).toMatchObject({ state: "failed" });
    expect(found?.says).toContain(says);
    expect(found?.fix).toContain(fix);
    expect(found?.fix).not.toMatch(/\n/);
    for (const secret of [TOKEN, "the-login"]) expect(JSON.stringify(all)).not.toContain(secret);
  },
);

test("each check has a case above that fails, but for the note about a power cut", () => {
  const roles = NAMES.filter((name) => name.startsWith("The container of a"));
  const failing = new Set(TROUBLES.map(([, , name]) => name));
  expect(NAMES.filter((name) => !failing.has(name) && !roles.includes(name))).toEqual([
    "After a power cut",
  ]);
});

test("the four containers are looked at one by one, each as its role", async () => {
  const roles: string[] = [];
  parts.checkRole = async (_, role) => {
    roles.push(role);
    throw new Error(`no ${role}`);
  };
  const all = await checkUp(fixture.dir, parts);
  expect(roles).toEqual(["builder", "fixer", "reviewer", "security_reviewer"]);
  const found = all.filter(({ name }) => name.startsWith("The container of a"));
  expect(found.map(({ state, says }) => `${state} ${says}`)).toEqual(
    roles.map((role) => `failed no ${role}`),
  );
});

test("a tool on the terminal's PATH but not on the service's is missing", async () => {
  const terminal = join(fixture.root, "terminal");
  mkdirSync(terminal);
  for (const name of ["git", "gh", "jq"]) {
    program(name, readFileSync(join(service, name), "utf8"), terminal);
    rmSync(join(service, name));
  }
  const before = process.env.PATH;
  process.env.PATH = [terminal, before].join(delimiter);
  try {
    // The terminal does find it.
    expect(execFileSync("jq", { encoding: "utf8" })).toBe("jq-1.7.1\n");
    expect(states(await checkUp(fixture.dir, parts))).toMatchObject({
      git: "failed",
      gh: "failed",
      jq: "failed",
    });
  } finally {
    process.env.PATH = before;
  }
});

test("what a failure keeps from being looked at is said, and is not one more failure", async () => {
  parts.docker = fails("Docker is not running");
  parts.checkRole = fails("nobody should ask");
  const all = await checkUp(fixture.dir, parts);
  const byState = (state: string) => all.filter((one) => one.state === state);
  expect(byState("failed").map(({ name }) => name)).toEqual(["Docker"]);
  expect(byState("skipped").map(({ name }) => name)).toEqual([
    "The agent image",
    ...NAMES.filter((name) => name.startsWith("The container of a")),
    "The project's tools",
    "A question to Claude",
  ]);
  expect(named(all, "The agent image")?.says).toContain("Docker");
});

test.each<[string, () => void, string, string]>([
  [
    "automatic login is off",
    () => program("defaults", "echo 'could not find the key autoLoginUser' >&2; exit 1"),
    "After a power cut",
    "until you log in",
  ],
  [
    "another user is logged in automatically",
    () => program("defaults", "echo somebody-else"),
    "After a power cut",
    "until you log in",
  ],
  [
    "the plan is used up",
    () => Object.assign(parts, { askClaude: async () => "used_up" }),
    "A question to Claude",
    "used up",
  ],
  [
    "Docker is another program than Docker Desktop",
    () => Object.assign(parts, { docker: async () => "OrbStack" }),
    "Docker at login",
    "OrbStack",
  ],
  [
    "macOS keeps Docker's settings from the runner",
    () => chmodSync(parts.dockerSettings, 0),
    "Docker at login",
    "Settings > General",
  ],
  [
    "the project names no tools",
    () => fixture.describe({}),
    "The project's tools",
    "names no tools",
  ],
])("%s: a note, and no failure", async (_, change, name, says) => {
  change();
  const all = await checkUp(fixture.dir, parts);
  expect(named(all, name)).toMatchObject({ state: "note", fix: null });
  expect(named(all, name)?.says).toContain(says);
  expect(all.filter(({ state }) => state === "failed" || state === "skipped")).toEqual([]);
});

test("Docker's settings that never open are given up on, and the other checks go on", async () => {
  // Opening a pipe that nobody writes to waits, as it may while macOS asks the owner.
  rmSync(parts.dockerSettings);
  execFileSync("mkfifo", [parts.dockerSettings]);
  parts.dockerSettingsWait = 300;
  const all = await checkUp(fixture.dir, parts);
  expect(all.map(({ name }) => name)).toEqual(NAMES);
  expect(named(all, "Docker at login")).toMatchObject({
    state: "note",
    says: expect.stringContaining("Settings > General"),
  });
  expect(all.filter(({ state }) => state !== "ok")).toHaveLength(1);
}, 30_000);

test("Docker Desktop that has no settings yet is a failure", async () => {
  rmSync(parts.dockerSettings);
  expect(named(await checkUp(fixture.dir, parts), "Docker at login")).toMatchObject({
    state: "failed",
    says: "Docker Desktop has no settings here yet",
  });
});

test("sleep that is turned off for the whole system counts as off", async () => {
  program("pmset", "printf ' SleepDisabled\\t\\t1\\n sleep                1\\n'");
  expect(states(await checkUp(fixture.dir, parts)).Sleep).toBe("ok");
});

test("a certificate that is not valid is refused by the real thing", async () => {
  const [key, cert] = [join(fixture.root, "key.pem"), join(fixture.root, "cert.pem")];
  const subject = ["-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost"];
  const how = ["-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", ...subject];
  execFileSync("openssl", ["req", ...how, "-keyout", key, "-out", cert], { stdio: "ignore" });
  const options = { key: readFileSync(key), cert: readFileSync(cert) };
  const server = createServer(options, (_, response) => {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(HEALTH));
  }).listen(0);
  await once(server, "listening");
  try {
    settings({ origin: `https://localhost:${(server.address() as AddressInfo).port}` });
    const { fetch: _, ...stubbed } = parts;
    const found = named(await checkUp(fixture.dir, stubbed), "The address");
    expect(found).toMatchObject({ state: "failed", says: expect.stringContaining("certificate") });
    expect(found?.fix).toContain("HTTPS");
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("what a program prints cannot change the terminal or fill it", async () => {
  parts.askClaude = fails(`\u001b[31mred\u001b[0m\nnext\u0007 ${"x".repeat(5000)}`);
  const says = named(await checkUp(fixture.dir, parts), "A question to Claude")?.says ?? "";
  expect(says).toMatch(/^red next +x+/);
  expect(says).not.toMatch(/\p{Cc}/u);
  expect(says.length).toBeLessThan(500);
});
