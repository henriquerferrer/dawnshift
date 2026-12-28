// Sweap's own tests for the scripts that are copied from it.
import { execFile } from "node:child_process";
import { existsSync, globSync } from "node:fs";
import { platform } from "node:os";
import { basename } from "node:path";
import { expect, test } from "vitest";

const SUITES = globSync("vendor/sweap/hooks/*.test.sh")
  .map((path) => basename(path, ".test.sh"))
  .sort();

/** These test no script, but how sweap is put together: its manifests and its agents. */
const NOT_OF_A_SCRIPT = ["hooks-manifest", "mcp-manifest", "reviewer-agent"];

/**
 * With the bash of Linux these fail now and then. A subshell that is killed right after it began
 * runs the script's last steps there, as if the script had ended. On a Mac, where Dawnshift runs,
 * bash is another version and does not do that.
 */
const UNSTEADY_ON_LINUX = ["pre-merge-gate", "stop-failure-notify", "sweap-merge"];

/**
 * GitHub tells each of its jobs which repository, branch and commit it is for. The suites make up
 * their own, and one case of ci-lane needs there to be none.
 */
const OUTSIDE_GITHUB = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith("GITHUB_")),
);

test("the lists name suites that exist", () => {
  expect(SUITES).toEqual(expect.arrayContaining([...NOT_OF_A_SCRIPT, ...UNSTEADY_ON_LINUX]));
});

test("the environment cannot change the copied merge driver", () => {
  expect(existsSync("vendor/sweap/hooks/sweap-merge.sh")).toBe(true);
  expect(existsSync("vendor/sweap/hooks/.sweap-merge-test-seams")).toBe(false);
});

for (const suite of SUITES.filter((name) => !NOT_OF_A_SCRIPT.includes(name))) {
  const skip = platform() === "linux" && UNSTEADY_ON_LINUX.includes(suite);
  const options = { skip, concurrent: true, timeout: 60 * 60_000 };
  test(`${suite} passes`, options, async () => {
    const env = {
      ...OUTSIDE_GITHUB,
      // Its made-up alerts are not for the owner.
      SWEAP_NOTIFY_HOOK: "/dev/null",
      // Each case of post-merge-auditcheck lasts this many seconds, and otherwise 28.
      SWEAP_AUDITCHECK_TIMEOUT: "15",
    };
    const ended = await new Promise<{ code: unknown; output: string }>((done) => {
      // `scaffold` expects the usual rights on new files, which some users of Linux do not have.
      const script = `umask 022 && exec /bin/bash vendor/sweap/hooks/${suite}.test.sh`;
      execFile("/bin/bash", ["-c", script], { env, maxBuffer: 1e8 }, (error, stdout, stderr) => {
        done({ code: error ? (error.code ?? error.message) : 0, output: stdout + stderr });
      });
    });
    const failures = ended.output.split("\n").filter((line) => /^\s*(FAIL|not ok)\b/.test(line));
    expect({ code: ended.code, failures }).toEqual({ code: 0, failures: [] });
  });
}
