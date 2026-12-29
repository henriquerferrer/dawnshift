import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { type Db, openDb, write } from "../../core/db/open.ts";
import { readFeatures } from "../../core/features.ts";
import { answerQuestion, readWaiting } from "../../core/questions.ts";
import { openRun, readRun } from "../../core/runs.ts";
import { Engine } from "../loop/engine.ts";
import { PROJECT, scripted, scriptedStages } from "./scripted.ts";

let dir: string;
let db: Db;
let engine: Engine;
let timer: NodeJS.Timeout;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dawnshift-scripted-"));
  db = openDb(join(dir, "test.db"), "demo");
  const { refresh, remove, close } = scripted(db);
  engine = new Engine(db, scriptedStages(0), refresh, remove, close);
  timer = setInterval(() => engine.look(), 5);
});

afterEach(() => {
  clearInterval(timer);
  db.close();
  rmSync(dir, { recursive: true });
});

const start = async (feature: string) => (await engine.start(PROJECT.id, feature)).id;
const until = (id: number, status: string) =>
  expect.poll(() => readRun(db, id)?.run.status, { interval: 5 }).toBe(status);
const steps = (id: number) =>
  readRun(db, id)
    ?.events.filter(({ kind }) => kind !== "note")
    .map(({ stage, kind }) => `${stage} ${kind}`);

/** Answers with the first option, and does not wait for the time to undo it. */
function answer(): void {
  const [question] = readWaiting(db).questions;
  if (!question?.options[0]) throw new Error("there is no question");
  answerQuestion(db, { id: question.id, option: question.options[0].label });
  write(db, () => db.prepare("UPDATE questions SET send_at = 1").run());
}

const groups = () =>
  Object.fromEntries((readFeatures(db, PROJECT.id)?.features ?? []).map((f) => [f.id, f.group]));

test("the first feature asks, is sent back by the review, has a check run again and merges", async () => {
  const id = await start("F1.1");
  await until(id, "waiting_answer");
  answer();
  await until(id, "merged");
  expect(steps(id)).toEqual([
    "build started",
    "build asked",
    "build answer",
    "build done",
    "review findings",
    "fix done",
    "review done",
    "publish done",
    "checks findings",
    "fix nothing_to_fix",
    "checks merging",
    "merge merged",
  ]);
  const notes = readRun(db, id)?.events.filter(({ kind }) => kind === "note");
  expect(notes?.map(({ text }) => text)).toEqual(
    expect.arrayContaining(["The failed check is run again", "The check passed this time"]),
  );
  expect(readRun(db, id)?.run.pr_number).toBeGreaterThan(0);
});

test("a merge makes the feature done, and the one that waited for it ready", async () => {
  const id = await start("F1.1");
  expect(groups()).toMatchObject({ "F1.1": "ready", "F1.4": "not_ready" });
  await until(id, "waiting_answer");
  answer();
  await until(id, "merged");
  await expect.poll(groups).toMatchObject({ "F1.1": "done", "F1.4": "ready" });
  await until(await start("F1.4"), "merged");
});

test("another feature asks a question about as long as the longest that the browser tests try", async () => {
  const id = await start("F1.2");
  await until(id, "waiting_answer");
  const [question] = readWaiting(db).questions;
  // That one has 300 characters, and four options of 80.
  expect(question?.prompt.length).toBeGreaterThan(250);
  expect(question?.prompt.length).toBeLessThanOrEqual(300);
  expect(question?.options).toHaveLength(4);
  for (const { label, description } of question?.options ?? []) {
    expect(label.length).toBeLessThanOrEqual(80);
    expect(description.length).toBeLessThanOrEqual(200);
  }
  answer();
  await until(id, "merged");
});

test("another one gets stuck, and Retry gets it to the end", async () => {
  const id = await start("F1.3");
  await until(id, "stuck");
  expect(readRun(db, id)?.run.reason).toMatch(/\w/);
  engine.resume(id, "retry");
  await until(id, "merged");
});

test("a run that is stopped ends there, and the same feature can be started again", async () => {
  const id = await start("F1.2");
  await until(id, "waiting_answer");
  engine.stop(id);
  await until(id, "stopped");
  expect(openRun(db)).toBeUndefined();
  expect(readWaiting(db)).toEqual({ questions: [], stuck: [] });
  await until(await start("F1.2"), "waiting_answer");
});
