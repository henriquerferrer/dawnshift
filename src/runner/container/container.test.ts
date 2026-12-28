import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Stuck } from "../loop/machine.ts";
import { aRun, WorkFixture } from "../workspace/fixture.ts";
import { createReview, createWorkspace } from "../workspace/folders.ts";
import { checkContainer } from "./check.ts";
import { agentArgs, gateArgs, openGate, type Role } from "./container.ts";
import { IMAGE } from "./docker.ts";

let fixture: WorkFixture;
const run = aRun();

beforeEach(() => {
  fixture = new WorkFixture();
  writeFileSync(join(fixture.dir, "claude-token"), "the real one\n");
  for (const name of ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "GH_TOKEN", "HTTPS_PROXY"]) {
    vi.stubEnv(name, "secret");
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
  fixture.remove();
});

const network = expect.stringMatching(/^dawnshift-[0-9a-f]{8}-run-1$/);
const labels = [
  ...["--label", "dawnshift.data=DIR"],
  ...["--label", expect.stringMatching(/^dawnshift\.runner=[0-9a-f]{8}$/)],
  ...["--label", "dawnshift.run=1"],
];
const user = `${process.getuid?.()}:${process.getgid?.()}`;

/** What `docker` is told for each role. The name and the lines about folders differ. */
const expected = (role: Role, folder: string, mounts: string[]) => [
  "run",
  "--rm",
  "--interactive",
  ...["--log-driver", "none"],
  ...["--name", expect.stringMatching(new RegExp(`^dawnshift-[0-9a-f]{8}-run-1-${role}-\\d+$`))],
  ...["--network", network],
  "--init",
  ...["--pull", "never"],
  ...["--user", user],
  ...["--cap-drop", "ALL"],
  ...["--security-opt", "no-new-privileges"],
  "--read-only",
  ...["--ipc", "none"],
  ...["--tmpfs", "/dev/mqueue:ro"],
  ...labels,
  ...["--memory", "6g", "--memory-swap", "6g"],
  ...["--pids-limit", "2048"],
  ...["--tmpfs", "/tmp:rw,exec,nosuid,nodev,mode=1777,size=2g"],
  ...["--hostname", "agent"],
  ...["--workdir", `/work/${folder}`],
  ...mounts.flatMap((mount) => ["--mount", mount]),
  ...[
    `HOME=/work/${folder}/home`,
    "PATH=/usr/local/go/bin:/usr/local/bin:/usr/bin:/bin",
    "LANG=C.UTF-8",
    `XDG_CACHE_HOME=/work/${folder}/cache`,
    `GOPATH=/work/${folder}/cache/go`,
    "GIT_NO_REPLACE_OBJECTS=1",
    "ANTHROPIC_BASE_URL=http://gate:8080",
    "CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01-made-up-by-dawnshift",
    "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1",
    "HTTPS_PROXY=http://gate:8080",
    "https_proxy=http://gate:8080",
    "NO_PROXY=gate",
    "no_proxy=gate",
  ].flatMap((variable) => ["--env", variable]),
  IMAGE,
  "claude",
  "--version",
];

test.each<[Role, string]>([
  ["builder", "build"],
  ["fixer", "build"],
  ["reviewer", "review-1"],
  ["security_reviewer", "review-1"],
])("the arguments for a %s are a fixed list", (role, folder) => {
  createWorkspace(fixture.dir, run);
  createReview(fixture.dir, run);
  const args = agentArgs(fixture.dir, run, role, { folder, args: ["claude", "--version"] });
  const mounts = [
    `type=bind,src=${fixture.in(folder)},dst=/work/${folder}`,
    `type=bind,src=${fixture.in("in")},dst=/work/in,readonly`,
    ...(folder === "build" ? [`type=bind,src=${fixture.in("out")},dst=/work/out`] : []),
  ];
  const ours = args.map((arg) => arg.replace(`=${fixture.dir}`, "=DIR"));
  expect(ours).toEqual(expected(role, folder, mounts));
});

test("the arguments for the gate are a fixed list, without the token", () => {
  fixture.describe({ allowedHosts: ["registry.npmjs.org"] });
  const args = gateArgs(fixture.dir, run).map((arg) => arg.replace(`=${fixture.dir}`, "=DIR"));
  expect(args).toEqual([
    "run",
    "--detach",
    ...["--log-opt", "max-size=1m"],
    ...["--name", expect.stringMatching(/^dawnshift-[0-9a-f]{8}-run-1-gate$/)],
    ...["--network", expect.stringMatching(/^name=dawnshift-[0-9a-f]{8}-run-1,alias=gate$/)],
    ...["--network", expect.stringMatching(/^dawnshift-[0-9a-f]{8}-run-1-out$/)],
    "--init",
    ...["--pull", "never"],
    ...["--user", user],
    ...["--cap-drop", "ALL"],
    ...["--security-opt", "no-new-privileges"],
    "--read-only",
    ...["--ipc", "none"],
    ...["--tmpfs", "/dev/mqueue:ro"],
    ...labels,
    ...["--memory", "1g", "--memory-swap", "1g"],
    ...["--pids-limit", "128"],
    ...["--mount", "type=bind,src=DIR/claude-token,dst=/run/claude-token,readonly"],
    IMAGE,
    ...["node", "/opt/dawnshift/gate.ts", "registry.npmjs.org"],
  ]);
});

test.each<[Role, string]>([
  ["builder", "review-1"],
  ["reviewer", "build"],
  ["reviewer", "review-1/../build"],
  ["fixer", "in"],
])("a %s gets no container for %s", (role, folder) => {
  expect(() => agentArgs(fixture.dir, run, role, { folder, args: ["true"] })).toThrow(
    `a ${role} does not work in ${folder}`,
  );
});

test("a path with a comma or a quote stays one path", () => {
  const work = join(fixture.root, 'a,readonly=false"b');
  fixture.settings({ workDir: work });
  const args = agentArgs(fixture.dir, run, "builder", { folder: "build", args: ["true"] });
  expect(args).toContain(
    `type=bind,"src=${work.replace('"', '""')}/example/run-1/build",dst=/work/build`,
  );
});

test("a runner that is root starts nothing", () => {
  vi.spyOn(process, "getuid").mockReturnValue(0);
  const start = () => agentArgs(fixture.dir, run, "builder", { folder: "build", args: ["true"] });
  expect(start).toThrow("root");
  expect(() => gateArgs(fixture.dir, run)).toThrow("root");
  vi.restoreAllMocks();
});

test("without a Claude login no gate opens", async () => {
  fixture.describe({});
  writeFileSync(join(fixture.dir, "claude-token"), "");
  await expect(openGate(fixture.dir, run)).rejects.toThrow("there is no Claude login in");
});

test("the check fails with a plain reason when Docker is not running", async () => {
  vi.stubEnv("DOCKER_HOST", `unix://${fixture.root}/none.sock`);
  const checked = checkContainer(fixture.dir, run, "builder");
  await expect(checked).rejects.toThrow("Docker is not running");
  // Which the engine takes as a reason not to try again.
  await expect(checked).rejects.toBeInstanceOf(Stuck);
});
