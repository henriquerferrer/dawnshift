// The checks of `dawnshift doctor` in real containers. Claude's servers are a stand-in. Needs Docker.
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import { WorkFixture } from "../workspace/fixture.ts";
import type { Owner } from "../workspace/folders.ts";
import { closeGate, type Role } from "./container.ts";
import { buildImage, docker } from "./docker.ts";
import { type StandIn, withStandIn } from "./fixture.ts";
import type { Turn } from "./standin.worker.ts";
import { askClaude, checkRole, missingTools } from "./trial.ts";

const run: Owner = { id: 0, project_id: "example", started_at: 0 };
let fixture: WorkFixture;
let standIn: StandIn | undefined;

beforeAll(buildImage, 900_000);

beforeEach(() => {
  fixture = new WorkFixture();
  writeFileSync(join(fixture.dir, "claude-token"), "not-a-real-one\n");
});

afterEach(async () => {
  await standIn?.remove();
  standIn = undefined;
  await closeGate(fixture.dir, run);
  fixture.remove();
}, 60_000);

const left = () =>
  docker("ps", "--all", "--quiet", "--filter", `label=dawnshift.data=${fixture.dir}`);

test("the container of each role is closed, and nothing of the checks stays", async () => {
  for (const role of ["builder", "fixer", "reviewer", "security_reviewer"] satisfies Role[]) {
    await checkRole(fixture.dir, role);
  }
  expect(await left()).toBe("");
  expect(existsSync(join(fixture.work, "example/run-0"))).toBe(false);
}, 240_000);

test("a tool is looked for in the image, and not on this computer", async () => {
  expect(
    await missingTools(fixture.dir, ["go", "sh", "launchctl", "just", "no-such-tool"]),
  ).toEqual(["launchctl", "no-such-tool"]);
}, 120_000);

const ask = async (turns: Turn[] = []) => {
  standIn = await withStandIn(fixture, run, { turns });
  return askClaude(fixture.dir, standIn.open);
};

test("one small question goes to Claude through the gate, with the real login", async () => {
  expect(await ask()).toBe("answered");
  const requests = (await standIn?.requests()) ?? [];
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({
    headers: { authorization: "Bearer not-a-real-one" },
    body: { model: expect.stringContaining("opus") },
  });
  expect(requests[0]?.body.tools ?? []).toEqual([]);
  expect(JSON.stringify(requests[0]?.body).length).toBeLessThan(5000);
}, 120_000);

test("a plan that is used up is told apart from a login that is refused", async () => {
  fixture.settings({ workDir: fixture.work, model: "used-up" });
  expect(await ask()).toBe("used_up");
  await standIn?.remove();
  fixture.settings({ workDir: fixture.work, model: "refused" });
  await expect(ask()).rejects.toThrow(/authenticat|401/i);
}, 180_000);
