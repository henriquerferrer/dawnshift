import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { clock } from "./clock.ts";
import { AnswerRequest } from "./contract.ts";
import { type Db, openDb, write } from "./db/open.ts";
import { answerQuestion, readWaiting, undoAnswer } from "./questions.ts";

const NOW = 1_800_000_000_000;
const OPTIONS = [
  { label: "Tea (Recommended)", description: "It is there already." },
  { label: "Coffee", description: "It has to be bought." },
];
let dir: string;
let db: Db;
let now: number;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dawnshift-questions-"));
  db = openDb(join(dir, "test.db"), "normal");
  now = NOW;
  vi.spyOn(clock, "now").mockImplementation(() => now);
});

afterEach(() => {
  vi.restoreAllMocks();
  db.close();
  rmSync(dir, { recursive: true });
});

/** Saves a row by hand, so that the database is what may refuse it. */
function insert(table: "runs" | "questions", row: Record<string, string | number | null>): number {
  const names = Object.keys(row);
  const sql = `INSERT INTO ${table} (${names}) VALUES (${names.map((name) => `@${name}`)})`;
  return write(db, () => Number(db.prepare(sql).run(row).lastInsertRowid));
}

const run = (changes: Record<string, string | number | null> = {}) =>
  insert("runs", {
    project_id: "example",
    feature_id: "F1.1",
    feature_title: "Drinks",
    feature_body: "text",
    stage: "fix",
    status: "waiting_answer",
    started_at: 1,
    ...changes,
  });

const question = (changes: Record<string, string | number | null> = {}) =>
  insert("questions", {
    run_id: 1,
    tool_use_id: "toolu_1",
    prompt: "Tea or coffee?",
    options: JSON.stringify(OPTIONS),
    asked_at: NOW - 60_000,
    ...changes,
  });

const row = (id: number) => db.prepare("SELECT * FROM questions WHERE id = ?").get(id);
const signals = () => db.prepare("SELECT topic, id FROM changes ORDER BY seq").all();
const about = (id: number) => ({ topic: "question", id: String(id) });

test("an answer is saved word for word, to be sent 10 seconds later, and signalled once", () => {
  run();
  const id = question();
  const text = ' Neither: "cocoa",\nplease \n';
  expect(answerQuestion(db, { id, text })).toEqual({ ok: true });
  expect(row(id)).toMatchObject({
    answer: text,
    answered_at: NOW,
    send_at: NOW + 10_000,
    sent_at: null,
  });
  expect(signals()).toEqual([about(id)]);
});

test("an option that was offered is an answer, and one that was not is refused", () => {
  run();
  const id = question();
  const before = row(id);
  for (const option of ["Cocoa", "coffee", "", "It has to be bought."]) {
    expect(answerQuestion(db, { id, option })).toEqual({ ok: false, reason: "not_offered" });
  }
  expect(row(id)).toEqual(before);
  expect(signals()).toEqual([]);
  expect(answerQuestion(db, { id, option: "Coffee" })).toEqual({ ok: true });
  expect(row(id)).toMatchObject({ answer: "Coffee" });
});

test("own text has from 1 to 2,000 characters, and is not changed", () => {
  const allowed = (request: unknown) => AnswerRequest.safeParse(request).success;
  const text = ` ${"x".repeat(1998)} `;
  expect(AnswerRequest.parse({ id: 1, text })).toEqual({ id: 1, text });
  expect(allowed({ id: 1, text: `${text}x` })).toBe(false);
  for (const empty of ["", " ", "\n\t "]) expect(allowed({ id: 1, text: empty })).toBe(false);
  expect(allowed({ id: 1, option: "Tea" })).toBe(true);
  expect(allowed({ id: 1, option: "Tea", text: "Coffee" }), "two answers").toBe(false);
  expect(allowed({ id: 1 })).toBe(false);
});

test("the second device to answer is refused with the answer that won", () => {
  run();
  const id = question();
  expect(answerQuestion(db, { id, option: "Coffee" })).toEqual({ ok: true });
  const won = row(id);
  const refused = { ok: false, reason: "answered", answer: "Coffee" };
  expect(answerQuestion(db, { id, text: "Cocoa" })).toEqual(refused);
  expect(answerQuestion(db, { id, option: "Coffee" })).toEqual(refused);
  expect(row(id)).toEqual(won);
  expect(signals()).toEqual([about(id)]);

  // The same goes for a page that was left open until long after.
  write(db, () => db.prepare("UPDATE questions SET sent_at = send_at").run());
  expect(answerQuestion(db, { id, text: "Cocoa" })).toEqual(refused);
});

test("an answer can be undone for 10 seconds, and the question can then be answered again", () => {
  run();
  const id = question();
  const asked = row(id);
  expect(undoAnswer(db, id), "there is no answer yet").toBe(false);
  answerQuestion(db, { id, option: "Coffee" });
  now += 9_999;
  expect(undoAnswer(db, id)).toBe(true);
  expect(row(id)).toEqual(asked);
  expect(undoAnswer(db, id)).toBe(false);
  expect(signals()).toEqual([about(id), about(id)]);

  expect(answerQuestion(db, { id, text: "Cocoa" })).toEqual({ ok: true });
  const answered = row(id);
  expect(answered).toMatchObject({ answer: "Cocoa", send_at: now + 10_000 });
  now += 10_000;
  expect(undoAnswer(db, id), "the time is over, though the runner has not sent it").toBe(false);
  expect(row(id)).toEqual(answered);
});

test("a question that is closed, or was never there, takes no answer and no undo", () => {
  run();
  const open = question({ closed_at: NOW });
  const answered = question({ closed_at: NOW, answer: "Tea", answered_at: NOW, send_at: NOW + 10 });
  for (const id of [open, answered, 99]) {
    expect(answerQuestion(db, { id, text: "Cocoa" })).toEqual({ ok: false, reason: "closed" });
    expect(undoAnswer(db, id)).toBe(false);
  }
  expect(signals()).toEqual([]);
});

test("what waits is the open question with its feature, also until its answer is sent", () => {
  expect(readWaiting(db)).toEqual({ questions: [], stuck: [] });
  run();
  question({ sent_at: NOW, answer: "Tea", answered_at: 1, send_at: 2 });
  question({ closed_at: NOW });
  const id = question({ tool_use_id: "toolu_3" });
  const open = {
    id,
    run_id: 1,
    project_id: "example",
    feature_id: "F1.1",
    feature_title: "Drinks",
    stage: "fix",
    prompt: "Tea or coffee?",
    options: OPTIONS,
    asked_at: NOW - 60_000,
    answer: null,
    send_at: null,
  };
  expect(readWaiting(db)).toEqual({ questions: [open], stuck: [] });
  answerQuestion(db, { id, option: "Coffee" });
  const answered = { ...open, answer: "Coffee", send_at: NOW + 10_000 };
  expect(readWaiting(db)).toEqual({ questions: [answered], stuck: [] });
});

test("a stuck run waits with its reason, and no other run does", () => {
  run({ status: "stopped", ended_at: 2, reason: "why" });
  run({ status: "merged", ended_at: 2, reason: "why" });
  const id = run({ status: "stuck", reason: "no access" });
  const stuck = {
    id,
    project_id: "example",
    feature_id: "F1.1",
    feature_title: "Drinks",
    stage: "fix",
    reason: "no access",
  };
  expect(readWaiting(db)).toEqual({ questions: [], stuck: [stuck] });
});

test("the database allows a run one open question, and refuses a row that says two things at once", () => {
  run();
  question({ sent_at: NOW, answer: "Tea", answered_at: 1, send_at: 2 });
  question();
  expect(() => question()).toThrow("UNIQUE");
  expect(() => question({ run_id: 9, closed_at: NOW })).toThrow("FOREIGN KEY");
  for (const columns of [
    { answer: "Tea" },
    { answer: "Tea", answered_at: 1 },
    { send_at: 2 },
    { sent_at: 3 },
    { answer: "Tea", answered_at: 1, send_at: 2, sent_at: 3, closed_at: 4 },
    { options: "Tea" },
  ]) {
    expect(() => question(columns), JSON.stringify(columns)).toThrow("CHECK");
  }
});
