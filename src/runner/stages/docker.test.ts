// Building and reviewing with the real Claude Code in real containers. Claude's servers are a
// stand-in. Needs Docker.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import { type Db, openDb } from "../../core/db/open.ts";
import { type Run, readRun } from "../../core/runs.ts";
import { databasePath } from "../../core/settings.ts";
import { ClaudeRunner } from "../agents/runner.ts";
import { closeGate, inContainer } from "../container/container.ts";
import { buildImage } from "../container/docker.ts";
import { type StandIn, withStandIn } from "../container/fixture.ts";
import type { Turn } from "../container/standin.worker.ts";
import { Engine } from "../loop/engine.ts";
import { gitIn, item } from "../projects/fixture.ts";
import { aRun, WorkFixture } from "../workspace/fixture.ts";
import { buildStage } from "./build.ts";
import { fixStage } from "./fix.ts";
import { isReviewed, reviewStage } from "./review.ts";
import type { Parts } from "./work.ts";

let fixture: WorkFixture;
let db: Db;
let standIn: StandIn | undefined;

beforeAll(buildImage, 900_000);

beforeEach(() => {
  fixture = new WorkFixture();
  fixture.commit(item("F1.1"));
  writeFileSync(join(fixture.dir, "claude-token"), "not a real one".replaceAll(" ", "-"));
  db = openDb(databasePath(fixture.dir), "normal");
});

afterEach(async () => {
  await standIn?.remove();
  standIn = undefined;
  await closeGate(fixture.dir, aRun());
  db.close();
  fixture.remove();
}, 60_000);

const bash = (command: string): Turn => ({ tool: "Bash", input: { command, description: "x" } });
const handsIn = (input: object): Turn => ({ tool: "StructuredOutput", input });
const built = handsIn({ summary: "It says one", tests: "red, green", notes: [] });

test("a builder's work comes back once, and a reviewer sees what was put right", async () => {
  const turns = [
    bash("echo one > app.txt && git add . && git commit --quiet --message one"),
    built,
    bash("sed -i 's/^status: todo/status: done/' roadmap/F1.1.md && git commit -qam two"),
    built,
    { tool: "Read", input: { file_path: "/work/in/review.diff" } },
    handsIn({ verdict: "approve", findings: [], advisory: [] }),
  ];
  standIn = await withStandIn(fixture, aRun(), { turns });
  // The real check would open the gate that leads to Claude. It has tests of its own.
  const check = async () => standIn?.open();
  const { dir } = fixture;
  const parts: Parts = {
    dir,
    agents: new ClaudeRunner(dir, { check }),
    check,
    inside: (run, role, command) => inContainer(dir, run, role, command),
  };
  const never = () => new Promise<never>(() => {});
  const engine = new Engine(
    db,
    {
      build: buildStage(parts),
      review: reviewStage(parts),
      fix: fixStage(parts),
      publish: never,
      checks: never,
      merge: never,
    },
    async () => {
      const body = item("F1.1")["roadmap/F1.1.md"] as string;
      return {
        id: "example",
        features: [{ id: "F1.1", title: "One", group: "ready", reason: null, body }],
      };
    },
  );
  await engine.start("example", "F1.1");
  const run = () => readRun(db, 1)?.run as Run;
  const isOver = () => run().stage === "publish" || run().attempts > 0 || run().status === "stuck";
  await expect.poll(isOver, { timeout: 200_000 }).toBe(true);

  const events = readRun(db, 1)?.events.map(({ text, detail }) => `${text}: ${detail}`);
  expect(run().stage, events?.join("\n")).toBe("publish");
  expect(await isReviewed(dir, run())).toBe(true);
  const { checkout } = fixture.project;
  expect(gitIn(checkout, "log", "--format=%s", "main..dawnshift/F1.1-run-1")).toBe("two\none");
  const sent = (await standIn.requests()).filter(({ body }) => (body.tools as [])?.length > 0);
  const last = JSON.stringify(sent.at(-1)?.body);
  expect(last).toContain("+status: done");
  expect(last).toContain("Your task: review one feature");
  expect(last).not.toContain("It says one");
  const again = sent.find(({ body }) => JSON.stringify(body).includes("cannot take it like this"));
  expect(JSON.stringify(again?.body)).toContain("does not say `status: done`");
  engine.stop(1);
}, 300_000);
