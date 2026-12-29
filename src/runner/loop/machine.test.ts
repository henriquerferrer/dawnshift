import { expect, test } from "vitest";
import { Stage, type Status } from "../../core/contract.ts";
import type { Run } from "../../core/runs.ts";
import { type Change, next, type Outcome, resume, stop, type Why } from "./machine.ts";

const NOW = 1_000_000_000;
const MINUTE = 60_000;
const facts = { now: NOW, foundIn: "checks" } as const;

function run(changes: Partial<Run> = {}): Run {
  return {
    id: 3,
    project_id: "example",
    feature_id: "F1.1",
    feature_title: "One",
    feature_body: "text",
    stage: "build",
    status: "running",
    attempts: 0,
    sent_back: 0,
    fix_rounds: 0,
    reviewed_sha: null,
    pushed_at: null,
    session_id: null,
    branch: null,
    workspace: null,
    pr_number: null,
    head_sha: null,
    resume_at: null,
    stop_requested: 0,
    reason: null,
    started_at: 1,
    ended_at: null,
    ...changes,
  };
}

/** One outcome of each kind. The type makes a new kind an error here. */
const OUTCOMES: { [Kind in Outcome["kind"]]: Outcome & { kind: Kind } } = {
  done: { kind: "done" },
  findings: { kind: "findings", findings: ["a name is wrong", "a test is missing"] },
  nothing_to_fix: { kind: "nothing_to_fix", reason: "the network was down" },
  asked: { kind: "asked", toolUseId: "toolu_1", question: { text: "Tea?", options: [] } },
  usage_limit: { kind: "usage_limit", resumeAt: NOW + 5 * MINUTE },
  behind: { kind: "behind" },
  merging: { kind: "merging" },
  merged: { kind: "merged" },
  failed: { kind: "failed", reason: "no network" },
  stuck: { kind: "stuck", reason: "no access" },
};
const KINDS = Object.keys(OUTCOMES) as Outcome["kind"][];
const ALL = Stage.options;

/** The table of the design note, row by row. */
const TABLE: [Stage[], Outcome["kind"], Stage | "same", Status][] = [
  [["build"], "done", "review", "running"],
  [["review"], "done", "publish", "running"],
  [["review"], "findings", "fix", "running"],
  [["fix"], "done", "review", "running"],
  [["fix"], "nothing_to_fix", "checks", "running"],
  [["build", "fix"], "asked", "same", "waiting_answer"],
  [["publish"], "done", "checks", "running"],
  [["publish"], "findings", "fix", "running"],
  [["checks", "merge"], "findings", "fix", "running"],
  [["checks", "merge"], "behind", "publish", "running"],
  [["checks", "merge"], "merging", "merge", "running"],
  [["checks", "merge"], "merged", "same", "merged"],
  [["build", "review", "fix"], "usage_limit", "same", "waiting_usage"],
  [ALL, "failed", "same", "running"],
  [ALL, "stuck", "same", "stuck"],
];
const PAIRS = TABLE.flatMap(([stages, kind, to, status]) =>
  stages.map((stage) => ({ stage, kind, to: to === "same" ? stage : to, status })),
);

test.each(PAIRS)("$stage, $kind: $to, $status", ({ stage, kind, to, status }) => {
  const { run: after, events } = next(run({ stage }), OUTCOMES[kind], facts);
  expect(after).toMatchObject({ stage: to, status, ended_at: status === "merged" ? NOW : null });
  // `merging` in `merge` changes nothing, so it tells nothing.
  expect(events.map((event) => event.kind)).toEqual(
    stage === "merge" && kind === "merging" ? [] : [kind],
  );
});

const OTHERS = ALL.flatMap((stage) =>
  KINDS.filter((kind) => !PAIRS.some((pair) => pair.stage === stage && pair.kind === kind)).map(
    (kind) => ({ stage, kind }),
  ),
);

test.each(OTHERS)("$stage, $kind: throws", ({ stage, kind }) => {
  expect(() => next(run({ stage }), OUTCOMES[kind], facts)).toThrow(
    `the ${stage} stage cannot end with ${kind}`,
  );
});

test("each stage is tried with each outcome", () => {
  expect(PAIRS.length + OTHERS.length).toBe(ALL.length * KINDS.length);
});

test("nothing_to_fix is for a failed check, so it throws after other findings", () => {
  const fixing = run({ stage: "fix" });
  expect(next(fixing, OUTCOMES.nothing_to_fix, { now: NOW, foundIn: "merge" }).run.stage).toBe(
    "checks",
  );
  for (const foundIn of ["review", "publish", undefined] as const) {
    expect(() => next(fixing, OUTCOMES.nothing_to_fix, { now: NOW, foundIn })).toThrow(
      "the fix stage cannot end with nothing_to_fix",
    );
  }
});

test("a run that is not running takes no outcome, except that a stopped one can turn out merged", () => {
  const waiting: Status[] = ["waiting_answer", "waiting_usage", "stuck", "merged"];
  for (const status of waiting) {
    for (const kind of KINDS) {
      expect(() => next(run({ stage: "checks", status }), OUTCOMES[kind], facts)).toThrow(
        `run 3 is ${status}`,
      );
    }
  }
  for (const stage of ALL) {
    const stopped = run({ stage, status: "stopped", stop_requested: 1, ended_at: 5 });
    for (const kind of KINDS.filter((kind) => kind !== "merged")) {
      expect(() => next(stopped, OUTCOMES[kind], facts)).toThrow("run 3 is stopped");
    }
    expect(next(stopped, OUTCOMES.merged, facts).run).toEqual({
      ...stopped,
      status: "merged",
      ended_at: NOW,
    });
  }
});

test("stuck ends the tries at once, with its reason", () => {
  const { run: after, events } = next(run(), OUTCOMES.stuck, facts);
  expect(after).toMatchObject({ status: "stuck", reason: "no access", resume_at: null });
  expect(events).toEqual([{ kind: "stuck", text: expect.any(String), detail: "no access" }]);
});

test("a stage that fails is due again after 1 and 5 minutes, and is then stuck", () => {
  const first = next(run({ sent_back: 1 }), OUTCOMES.failed, facts).run;
  expect(first).toMatchObject({
    status: "running",
    attempts: 1,
    sent_back: 1,
    resume_at: NOW + MINUTE,
    reason: null,
  });
  const second = next(first, OUTCOMES.failed, facts).run;
  expect(second).toMatchObject({ status: "running", attempts: 2, resume_at: NOW + 5 * MINUTE });
  const third = next(second, OUTCOMES.failed, facts);
  expect(third.run).toMatchObject({ status: "stuck", reason: "no network", resume_at: null });
  expect(third.events.map(({ kind, detail }) => [kind, detail])).toEqual([
    ["failed", "no network"],
    ["stuck", "no network"],
  ]);
});

test("a new stage starts with no failed tries and nothing sent back", () => {
  const used = run({ stage: "review", attempts: 2, sent_back: 1, resume_at: 5 });
  expect(next(used, OUTCOMES.done, facts).run).toMatchObject({
    stage: "publish",
    attempts: 0,
    sent_back: 0,
    resume_at: null,
  });
  // The same stage goes on after these, so what it has used up stays used up.
  for (const kind of ["asked", "usage_limit"] as const) {
    const waiting = next({ ...used, stage: "fix" }, OUTCOMES[kind], facts).run;
    expect(waiting, kind).toMatchObject({ attempts: 2, sent_back: 1 });
    const on = resume(waiting, kind === "asked" ? "answer" : "usage_reset").run;
    expect(on, kind).toMatchObject({ stage: "fix", attempts: 2, sent_back: 1, resume_at: null });
  }
});

test("the sixth need for a fix is stuck with the last findings, and Retry allows five more", () => {
  let current = run({ stage: "review" });
  for (const round of [1, 2, 3, 4, 5]) {
    current = next(current, OUTCOMES.findings, facts).run;
    expect(current).toMatchObject({ stage: "fix", status: "running", fix_rounds: round });
    current = next(current, OUTCOMES.done, facts).run;
  }
  const last: Outcome = { kind: "findings", findings: ["the last one", "and another"] };
  const sixth = next(current, last, facts);
  expect(sixth.run).toMatchObject({
    stage: "review",
    status: "stuck",
    reason: "the last one\nand another",
  });
  expect(sixth.events.map(({ kind }) => kind)).toEqual(["findings", "stuck"]);

  current = resume(sixth.run, "retry").run;
  expect(current).toMatchObject({ stage: "review", status: "running" });
  for (const _ of [1, 2, 3, 4, 5]) {
    current = next(current, OUTCOMES.findings, facts).run;
    expect(current).toMatchObject({ stage: "fix", status: "running" });
    current = next(current, OUTCOMES.done, facts).run;
  }
  expect(next(current, last, facts).run.status).toBe("stuck");
});

test("a usage limit waits until the plan can be used again, or 30 minutes without a usable time", () => {
  const wait = (resumeAt: number | null) =>
    next(run(), { kind: "usage_limit", resumeAt }, facts).run.resume_at;
  expect(wait(NOW + 1)).toBe(NOW + 1);
  expect(wait(null)).toBe(NOW + 30 * MINUTE);
  expect(wait(NOW), "a time that is over").toBe(NOW + 30 * MINUTE);
});

test("each finding that the fixer dismissed is an event with its reason", () => {
  const dismissed = [
    { finding: "a name is wrong", reason: "the project uses it" },
    { finding: "a test is missing", reason: "it is in another file" },
  ];
  expect(next(run({ stage: "fix" }), { kind: "done", dismissed }, facts).events).toEqual([
    { kind: "dismissed", text: "a name is wrong", detail: "the project uses it" },
    { kind: "dismissed", text: "a test is missing", detail: "it is in another file" },
    { kind: "done", text: expect.any(String), detail: null },
  ]);
});

test("what the fixer dismissed next to nothing_to_fix is kept as well", () => {
  const dismissed = [{ finding: "a name is wrong", reason: "the project uses it" }];
  const outcome = { ...OUTCOMES.nothing_to_fix, dismissed } as const;
  expect(next(run({ stage: "fix" }), outcome, facts).events).toEqual([
    { kind: "dismissed", text: "a name is wrong", detail: "the project uses it" },
    { kind: "nothing_to_fix", text: expect.any(String), detail: "the network was down" },
  ]);
});

const resumes: [Status, Why][] = [
  ["waiting_answer", "answer"],
  ["waiting_usage", "usage_reset"],
  ["stuck", "retry"],
];

test("each wait has its own way to go on", () => {
  for (const [status] of [...resumes, ["running"], ["stopped"], ["merged"]] as [Status][]) {
    for (const [from, why] of resumes) {
      const waiting = run({ status, stage: "fix" });
      if (status !== from) {
        expect(() => resume(waiting, why)).toThrow(`run 3 is ${status}, not ${from}`);
        continue;
      }
      const { run: after, events } = resume(waiting, why);
      expect(after).toMatchObject({ status: "running", stage: "fix" });
      expect(events.map(({ kind }) => kind)).toEqual([why]);
    }
  }
});

test("Retry gives the stage its tries back", () => {
  const stuck = run({ status: "stuck", attempts: 3, sent_back: 1, fix_rounds: 5, reason: "x" });
  expect(resume(stuck, "retry").run).toMatchObject({ attempts: 0, sent_back: 0, fix_rounds: 0 });
});

test("Stop works in each open status, and in no other", () => {
  for (const status of ["running", "waiting_answer", "waiting_usage", "stuck"] as const) {
    const { run: after, events } = stop(run({ status, resume_at: 5 }), NOW);
    expect(after).toMatchObject({
      status: "stopped",
      stop_requested: 1,
      resume_at: null,
      ended_at: NOW,
    });
    expect(events.map(({ kind }) => kind)).toEqual(["stopped"]);
  }
  for (const status of ["stopped", "merged"] as const) {
    expect(() => stop(run({ status }), NOW)).toThrow(`run 3 is ${status}`);
  }
});

test("a change of status leaves no old reason behind", () => {
  const old = { reason: "old" };
  const changes: [string, Change, string | null][] = [
    ...PAIRS.filter(({ status }) => status !== "running").map(
      ({ stage, kind }): [string, Change, string | null] => [
        `${stage} ${kind}`,
        next(run({ stage, ...old }), OUTCOMES[kind], facts),
        kind === "stuck" ? "no access" : null,
      ],
    ),
    ...ALL.map((stage): [string, Change, string] => [
      `${stage} fails for the third time`,
      next(run({ stage, attempts: 2, ...old }), OUTCOMES.failed, facts),
      "no network",
    ]),
    [
      "the sixth need for a fix",
      next(run({ stage: "review", fix_rounds: 5, ...old }), OUTCOMES.findings, facts),
      "a name is wrong\na test is missing",
    ],
    [
      "merged with a reason",
      next(run({ stage: "merge", ...old }), { kind: "merged", reason: "the file differs" }, facts),
      "the file differs",
    ],
    [
      "stopped, then merged",
      next(run({ status: "stopped", ended_at: 5, ...old }), OUTCOMES.merged, facts),
      null,
    ],
    ...resumes.map(([status, why]): [string, Change, null] => [
      why,
      resume(run({ status, ...old }), why),
      null,
    ]),
    ["stop", stop(run({ status: "stuck", ...old }), NOW), null],
  ];
  for (const [what, change, reason] of changes) expect(change.run.reason, what).toBe(reason);
});

test("a run that got stuck, was retried and merged cleanly has no reason", () => {
  const stuck = next(run({ stage: "merge" }), OUTCOMES.stuck, facts).run;
  const merged = next(resume(stuck, "retry").run, OUTCOMES.merged, facts).run;
  expect(merged).toMatchObject({ status: "merged", reason: null });
});
