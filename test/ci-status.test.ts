import { execFileSync, spawnSync } from "node:child_process";
import { expect, test } from "vitest";

const script = ".github/scripts/ci-status.sh";

function block(job: string, status: string): unknown {
  const out = execFileSync("bash", [script, job, status], { encoding: "utf8" });
  const json = out.match(/```json\n([\s\S]*?)\n```/)?.[1];
  return JSON.parse(json ?? "");
}

test.each(["success", "failure", "cancelled"])("reports %s in the documented shape", (status) => {
  expect(block("lint", status)).toEqual({
    job: "lint",
    status,
    annotations: [],
    repro: "just ci-replay lint",
    next_action: expect.stringContaining("just ci-replay lint"),
  });
});

test("refuses to report without a status", () => {
  expect(spawnSync("bash", [script, "lint"]).status).not.toBe(0);
});
