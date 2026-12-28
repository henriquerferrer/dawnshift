// Sweap's own tests for the scripts that are copied from it.
import { execFile } from "node:child_process";
import { existsSync, globSync } from "node:fs";
import { platform } from "node:os";
import { basename } from "node:path";
import { expect, test } from "vitest";

const SUITES = globSync("vendor/sweap/hooks/*.test.sh")
  .map((path) => basename(path, ".test.sh"))
  .sort();

/** They test files of sweap that are not copied, or need such files beside the script. */
const NEED_MORE = [
  "claude-review-verdict",
  "claude-review-workflow",
  "hooks-manifest",
  "mcp-manifest",
  "reviewer-agent",
  "run-kickoff-check",
  "scaffold",
];

/**
 * With the bash of Linux these fail now and then. A subshell that is killed right after it began
 * runs the script's last steps there, as if the script had ended. On a Mac, where Dawnshift runs,
 * bash is another version and does not do that.
 */
const UNSTEADY_ON_LINUX = ["pre-merge-gate", "stop-failure-notify", "sweap-merge"];

test("the lists name suites that exist", () => {
  expect(SUITES).toEqual(expect.arrayContaining([...NEED_MORE, ...UNSTEADY_ON_LINUX]));
});

test("the environment cannot change the copied merge driver", () => {
  expect(existsSync("vendor/sweap/hooks/sweap-merge.sh")).toBe(true);
  expect(existsSync("vendor/sweap/hooks/.sweap-merge-test-seams")).toBe(false);
});

for (const suite of SUITES.filter((name) => !NEED_MORE.includes(name))) {
  const skip = platform() === "linux" && UNSTEADY_ON_LINUX.includes(suite);
  const options = { skip, concurrent: true, timeout: 20 * 60_000 };
  test(`${suite} passes`, options, async () => {
    const env = {
      ...process.env,
      // Its made-up alerts are not for the owner.
      SWEAP_NOTIFY_HOOK: "/dev/null",
      // Each case of post-merge-auditcheck lasts this many seconds, and otherwise 28.
      SWEAP_AUDITCHECK_TIMEOUT: "15",
    };
    const ended = await new Promise<{ code: unknown; output: string }>((done) => {
      const args = [`vendor/sweap/hooks/${suite}.test.sh`];
      execFile("/bin/bash", args, { env, maxBuffer: 1e8 }, (error, stdout, stderr) => {
        done({ code: error ? (error.code ?? error.message) : 0, output: stdout + stderr });
      });
    });
    const failures = ended.output.split("\n").filter((line) => /^\s*(FAIL|not ok)\b/.test(line));
    expect({ code: ended.code, failures }).toEqual({ code: 0, failures: [] });
  });
}
