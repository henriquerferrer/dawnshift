import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { logPath } from "../core/settings.ts";
import { rotateLogs } from "./logs.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dawnshift-logs-"));
});
afterEach(() => rmSync(dir, { recursive: true }));

test("a log that is too large becomes the old one, and its program goes on in an empty file", async () => {
  const log = logPath(dir, "app");
  mkdirSync(dirname(log));
  // As launchd opens it.
  const file = openSync(log, "a");
  const program = spawn(
    process.execPath,
    ["-e", 'process.stdin.on("data", (text) => process.stdout.write(text))'],
    { stdio: ["pipe", file, file] },
  );
  closeSync(file);
  const write = async (text: string) => {
    program.stdin?.write(text);
    await expect.poll(() => readFileSync(log, "utf8"), { timeout: 10_000 }).toContain(text);
  };
  try {
    await write("first ");
    rotateLogs(dir, 10);
    expect(readFileSync(log, "utf8")).toBe("first ");
    expect(existsSync(`${log}.1`)).toBe(false);

    await write("second ");
    rotateLogs(dir, 10);
    expect(readFileSync(log, "utf8")).toBe("");
    expect(readFileSync(`${log}.1`, "utf8")).toBe("first second ");

    await write("third, and long");
    expect(readFileSync(log, "utf8")).toBe("third, and long");
    rotateLogs(dir, 10);
    expect(readFileSync(`${log}.1`, "utf8")).toBe("third, and long");
  } finally {
    program.kill();
    await once(program, "exit");
  }
}, 30_000);

test("both logs are looked at, and none has to be there", () => {
  expect(() => rotateLogs(dir, 10)).not.toThrow();
  mkdirSync(join(dir, "logs"));
  for (const name of ["app", "runner"] as const) writeFileSync(logPath(dir, name), "x".repeat(11));
  rotateLogs(dir, 10);
  for (const name of ["app", "runner"] as const) {
    expect(readFileSync(`${logPath(dir, name)}.1`, "utf8")).toHaveLength(11);
  }
});
