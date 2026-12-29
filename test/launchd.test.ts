import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";

let dir: string;
const inDir = (name: string) => join(dir, name);
const lines = () =>
  existsSync(inDir("log")) ? readFileSync(inDir("log"), "utf8").split("\n") : [];
const calls = (name: string) => lines().filter((line) => line === name).length;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dawnshift-launchd-"));
});

afterEach(() => rmSync(dir, { recursive: true, maxRetries: 5, retryDelay: 200 }));

/** Runs a line with launchd.ts, in a program that goes on after Ctrl-C, as the update does. */
function start(line: string) {
  // The service is there for as long as the file `there` is, and each call takes a moment.
  const launchctl = `#!/bin/sh
cd '${dir}'
echo "$1" >> log
sleep 0.5
case "$1" in
  print) [ -e there ] || exit 113 ;;
  bootstrap) touch there ;;
esac
`;
  writeFileSync(inDir("launchctl"), launchctl, { mode: 0o755 });
  const script = `
    process.on("SIGINT", () => {});
    const { start, stop } = await import(${JSON.stringify(resolve("scripts/launchd.ts"))});
    ${line}
    console.log("through");
  `;
  const program = spawn(process.execPath, ["--input-type=module", "-e", script], {
    // A process group of its own, as a terminal gives it.
    detached: true,
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
    stdio: ["ignore", "pipe", "inherit"],
  });
  let output = "";
  program.stdout.on("data", (chunk) => {
    output += chunk;
  });
  return {
    ended: once(program, "close"),
    output: () => output,
    /** What the terminal does to everything that runs in it. */
    pressCtrlC: () => process.kill(-(program.pid as number), "SIGINT"),
  };
}

const PATIENCE = { timeout: 15_000 };

test("Ctrl-C does not make a service that still stops count as gone", async () => {
  writeFileSync(inDir("there"), "");
  const program = start(`await stop("dawnshift.app");`);
  await expect.poll(() => calls("print"), PATIENCE).toBe(2);
  program.pressCtrlC();
  await expect.poll(() => calls("print") > 3 || program.output() !== "", PATIENCE).toBe(true);
  expect(program.output()).toBe("");
  rmSync(inDir("there"));
  await program.ended;
  expect(program.output()).toContain("through");
}, 60_000);

test("Ctrl-C does not keep a service from being started", async () => {
  const program = start(`start({ label: "dawnshift.app", path: "/app.plist" });`);
  await expect.poll(() => calls("bootstrap"), PATIENCE).toBe(1);
  program.pressCtrlC();
  await program.ended;
  expect(program.output()).toContain("through");
  expect(existsSync(inDir("there"))).toBe(true);
}, 60_000);

test("a service is not taken to be gone when launchctl fails in another way", async () => {
  const program = start(
    `await stop("dawnshift.app").catch((error) => console.log(error.message));`,
  );
  // Before the program has loaded what calls it.
  writeFileSync(inDir("launchctl"), "#!/bin/sh\necho 'no such luck' >&2\nexit 1\n");
  await program.ended;
  expect(program.output()).toContain("no such luck");
}, 60_000);
