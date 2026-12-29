// A question from the agent that asks it to the same agent going on with the answer.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";
import { clock } from "../core/clock.ts";
import type { Question } from "../core/contract.ts";
import { type Db, openDb } from "../core/db/open.ts";
import { answerQuestion, readWaiting, undoAnswer } from "../core/questions.ts";
import { readRun } from "../core/runs.ts";
import { Worker } from "../core/two-processes.ts";
import { FakeRunner, type Script } from "./agents/fake.ts";
import { follow } from "./agents/runner.ts";
import { Engine, type StageRunner } from "./loop/engine.ts";
import { sendAnswer } from "./questions.ts";
import type { Request } from "./questions.worker.ts";

const SECOND = 1000;
const TEA: Question = {
  text: "Tea or coffee?",
  options: [
    { label: "Tea", description: "It is there already." },
    { label: "Coffee", description: "It has to be bought." },
  ],
};
const MILK: Question = { text: "Milk?", options: [] };
let dir: string;
let path: string;
let db: Db;
let now: number;
let agents: FakeRunner;
let engine: Engine;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dawnshift-questions-"));
  path = join(dir, "test.db");
  db = openDb(path, "normal");
  now = 1_800_000_000_000;
  vi.spyOn(clock, "now").mockImplementation(() => now);
});

afterEach(() => {
  vi.restoreAllMocks();
  db.close();
  rmSync(dir, { recursive: true });
});

/** A stage that is one agent, as those that ask are. */
const byAgent: StageRunner = async (run, ctx) => {
  const events = agents.run({
    run,
    role: "builder",
    prompt: "Build it",
    resume: run.session_id,
    answer: ctx.answer(),
    schema: z.null(),
    signal: ctx.signal,
  });
  const ending = await follow(events, ctx);
  return ending.kind === "finished" ? { kind: "done" } : ending;
};

/** What a new runner on the same data folder has. */
function newEngine(
  review: StageRunner = async () => ({ kind: "findings", findings: ["a name is wrong"] }),
): Engine {
  const never: StageRunner = () => new Promise(() => {});
  return new Engine(
    db,
    {
      build: byAgent,
      review,
      fix: byAgent,
      publish: never,
      checks: never,
      merge: never,
    },
    async () => ({
      id: "example",
      features: [{ id: "F1.1", title: "Drinks", group: "ready", reason: null, body: "" }],
    }),
  );
}

/** Lets the engine carry on with what has just been saved. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 5));

async function start(...scripts: Script[]): Promise<void> {
  agents = new FakeRunner(...scripts);
  engine = newEngine();
  await engine.start("example", "F1.1");
  await settle();
}

async function lookAfter(seconds: number): Promise<void> {
  now += seconds * SECOND;
  engine.look();
  await settle();
}

const asks = (question: Question, id = "toolu_1"): Script => [
  { kind: "session", id: "session-1" },
  { kind: "asked", toolUseId: id, question },
];
const finishes: Script = [{ kind: "finished", data: null }];
const works: Script = () => new Promise(() => {});

const status = () => readRun(db, 1)?.run.status;
const kinds = () => readRun(db, 1)?.events.map(({ kind }) => kind);
const rows = () => db.prepare("SELECT * FROM questions ORDER BY id").all();
const signals = () => db.prepare("SELECT id FROM changes WHERE topic = 'question'").pluck().all();

test("a question waits, and its answer goes on with the same session and call, word for word", async () => {
  await start(asks(TEA), works);
  expect(status()).toBe("waiting_answer");
  expect(rows()).toMatchObject([
    { id: 1, run_id: 1, tool_use_id: "toolu_1", prompt: TEA.text, asked_at: now, answer: null },
  ]);
  expect(readWaiting(db).questions).toMatchObject([{ id: 1, options: TEA.options }]);
  await lookAfter(24 * 60 * 60);
  expect(status(), "it waits as long as it takes").toBe("waiting_answer");

  const text = ' Neither: "cocoa",\nplease \n';
  expect(answerQuestion(db, { id: 1, text })).toEqual({ ok: true });
  await lookAfter(10);
  expect(status()).toBe("running");
  expect(kinds()).toEqual(["started", "asked", "answer"]);
  expect(agents.requests).toMatchObject([
    { resume: null, answer: undefined },
    { resume: "session-1", answer: { toolUseId: "toolu_1", question: TEA, text } },
  ]);
  expect(readWaiting(db)).toEqual({ questions: [], stuck: [] });
});

test("an answer undone at 9 seconds is not sent; at 10 seconds it is sent once and stays", async () => {
  await start(asks(TEA), works);
  answerQuestion(db, { id: 1, option: "Tea" });
  await lookAfter(9);
  expect(status()).toBe("waiting_answer");
  expect(undoAnswer(db, 1)).toBe(true);
  await lookAfter(60);
  expect(status()).toBe("waiting_answer");
  expect(rows()).toMatchObject([{ answer: null, sent_at: null }]);

  answerQuestion(db, { id: 1, option: "Coffee" });
  now += 9.999 * SECOND;
  await lookAfter(0);
  expect(status()).toBe("waiting_answer");
  await lookAfter(0.001);
  expect(rows()).toMatchObject([{ answer: "Coffee", sent_at: now }]);
  const sent = rows();
  expect(undoAnswer(db, 1)).toBe(false);
  await lookAfter(1);
  await lookAfter(60);
  expect(rows()).toEqual(sent);
  expect(kinds()).toEqual(["started", "asked", "answer"]);
  expect(agents.requests.map(({ answer }) => answer?.text)).toEqual([undefined, "Coffee"]);
});

test("saving, answering, undoing, sending and closing a question each signal once", async () => {
  await start(asks(TEA), asks(MILK, "toolu_2"));
  expect(signals()).toEqual(["1"]);
  answerQuestion(db, { id: 1, option: "Tea" });
  expect(signals().length).toBe(2);
  undoAnswer(db, 1);
  expect(signals().length).toBe(3);
  answerQuestion(db, { id: 1, option: "Tea" });
  expect(signals().length).toBe(4);
  await lookAfter(10);
  // The send, and the question that the agent has next.
  expect(signals()).toEqual(["1", "1", "1", "1", "1", "2"]);
  engine.stop(1);
  expect(signals().slice(6)).toEqual(["2"]);
  engine.stop(1);
  expect(signals().length).toBe(7);
});

test("stopping a run closes its question, and it is not answered or sent afterwards", async () => {
  await start(asks(TEA));
  engine.stop(1);
  expect(rows()).toMatchObject([{ closed_at: now, sent_at: null }]);
  expect(readWaiting(db).questions).toEqual([]);
  expect(answerQuestion(db, { id: 1, option: "Tea" })).toEqual({ ok: false, reason: "closed" });

  await start(asks(TEA));
  answerQuestion(db, { id: 2, option: "Tea" });
  engine.stop(2);
  await lookAfter(10);
  expect(undoAnswer(db, 2)).toBe(false);
  expect(rows()).toMatchObject([{}, { answer: "Tea", sent_at: null }]);
  expect(readRun(db, 2)?.run.status).toBe("stopped");
  expect(agents.requests.length).toBe(1);
});

test("a new runner sends the answer, and one after that gives the stage the same answer", async () => {
  await start(asks(TEA), works, works);
  const waiting = rows();
  engine = newEngine();
  await lookAfter(60);
  expect(rows()).toEqual(waiting);
  expect(agents.requests.length).toBe(1);

  answerQuestion(db, { id: 1, text: "Cocoa" });
  await lookAfter(5);
  engine = newEngine();
  await lookAfter(5);
  const sent = rows();
  engine = newEngine();
  await lookAfter(1);
  expect(rows()).toEqual(sent);
  expect(kinds()).toEqual(["started", "asked", "answer"]);
  const answer = { toolUseId: "toolu_1", question: TEA, text: "Cocoa" };
  expect(agents.requests.slice(1)).toMatchObject([
    { resume: "session-1", answer },
    { resume: "session-1", answer },
  ]);
});

test("an answer is not sent when the run cannot go on with it", async () => {
  await start(asks(TEA));
  answerQuestion(db, { id: 1, option: "Tea" });
  now += 10 * SECOND;
  const before = { rows: rows(), signals: signals() };
  const fail = () => {
    throw new Error("the disk is full");
  };
  expect(() => sendAnswer(db, 1, fail)).toThrow("the disk is full");
  expect({ rows: rows(), signals: signals() }).toEqual(before);
});

test("a stage has the latest answer in each of its tries, and the next stage does not", async () => {
  const fails: Script = [{ kind: "failed", reason: "no network" }];
  await start(asks(TEA), fails, asks(MILK, "toolu_2"), finishes, finishes, asks(TEA), finishes);
  answerQuestion(db, { id: 1, option: "Tea" });
  await lookAfter(10);
  await lookAfter(60);
  answerQuestion(db, { id: 2, text: "No" });
  // Then a build that is done, a review with findings, a fix, the same again, and a fix that asks.
  await lookAfter(10);
  expect(readRun(db, 1)?.run).toMatchObject({ stage: "fix", status: "waiting_answer" });
  answerQuestion(db, { id: 3, option: "Coffee" });
  await lookAfter(10);
  expect(agents.requests.map(({ answer }) => answer && [answer.toolUseId, answer.text])).toEqual([
    undefined,
    ["toolu_1", "Tea"],
    ["toolu_1", "Tea"],
    ["toolu_2", "No"],
    undefined,
    undefined,
    ["toolu_1", "Coffee"],
    undefined,
  ]);
});

test("a stage can read each answer of the run that was sent, the oldest first", async () => {
  await start(asks(TEA), asks(MILK, "toolu_2"), finishes);
  let answers: unknown;
  engine = newEngine((_, ctx) => {
    answers = ctx.answers();
    return new Promise(() => {});
  });
  answerQuestion(db, { id: 1, option: "Tea" });
  await lookAfter(10);
  answerQuestion(db, { id: 2, text: "No,\nthanks" });
  await lookAfter(10);
  expect(answers).toEqual([
    { question: "Tea or coffee?", answer: "Tea" },
    { question: "Milk?", answer: "No,\nthanks" },
  ]);
});

const WORKER = new URL("./questions.worker.ts", import.meta.url);

test("an undo and a send in two processes at the same moment: exactly one takes effect", async () => {
  const [app, runner] = await Promise.all([
    Worker.start<Request>(path, WORKER),
    Worker.start<Request>(path, WORKER),
  ]);
  try {
    await runner.ask({ do: "start", at: 0, now });
    let sends = 0;
    // How much later than the send the undo starts, in milliseconds. The send does more before it
    // writes. After a round that the undo won it starts a little later, and otherwise a little earlier,
    // so that they meet on a slow machine too.
    let later = 0;
    for (let round = 0; round < 100; round++) {
      now += 60 * SECOND;
      const id = readWaiting(db).questions[0]?.id as number;
      expect(answerQuestion(db, { id, text: "Cocoa" })).toEqual({ ok: true });
      const at = Date.now() + 5;
      const due = now + 10 * SECOND;
      // By the clock each of them comes just in time.
      const [undone] = await Promise.all([
        app.ask({ do: "undo", id, at: at + later, now: due - 1 }),
        runner.ask({ do: "look", at, now: due }),
      ]);
      const row = db.prepare("SELECT answer, sent_at FROM questions WHERE id = ?").get(id);
      expect(row, `round ${round}`).toEqual(
        undone.done ? { answer: null, sent_at: null } : { answer: "Cocoa", sent_at: due },
      );
      if (!undone.done) sends++;
      later += undone.done ? 0.1 : -0.1;
      expect(kinds()?.filter((kind) => kind === "answer").length, `round ${round}`).toBe(sends);
    }
    expect(sends, "the undo won some rounds").toBeLessThan(100);
    expect(sends, "the send won some rounds").toBeGreaterThan(0);
  } finally {
    await Promise.all([app.stop(), runner.stop()]);
  }
}, 60_000);

test("two answers in two processes at the same moment: one wins, and the other hears it", async () => {
  const devices = await Promise.all([
    Worker.start<Request>(path, WORKER),
    Worker.start<Request>(path, WORKER),
  ]);
  try {
    await start(asks(TEA));
    for (let round = 0; round < 50; round++) {
      const at = Date.now() + 5;
      const answers = await Promise.all(
        devices.map((device, index) =>
          device.ask({ do: "answer", answer: { id: 1, text: `from ${index}` }, at, now }),
        ),
      );
      const winner = answers.findIndex(({ done }) => (done as { ok: boolean }).ok);
      expect(rows(), `round ${round}`).toMatchObject([{ answer: `from ${winner}` }]);
      expect(answers[1 - winner]?.done, `round ${round}`).toEqual({
        ok: false,
        reason: "answered",
        answer: `from ${winner}`,
      });
      expect(undoAnswer(db, 1)).toBe(true);
    }
  } finally {
    await Promise.all(devices.map((device) => device.stop()));
  }
}, 60_000);
