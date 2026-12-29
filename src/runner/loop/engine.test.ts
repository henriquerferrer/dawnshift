import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { clock } from "../../core/clock.ts";
import { type Feature, Stage } from "../../core/contract.ts";
import { type Db, openDb, write } from "../../core/db/open.ts";
import { openRun, type Run, readRun } from "../../core/runs.ts";
import { type Context, Engine, type Left, type Stages } from "./engine.ts";
import { type Outcome, Stuck } from "./machine.ts";

const MINUTE = 60_000;
let dir: string;
let db: Db;
let now: number;
let features: Feature[];
let refreshes: number;
let engine: Engine;

/** The tries of a stage, in order. Each one lasts until the test ends it. */
type Try = { run: Run; ctx: Context; end: (outcome: Outcome) => Promise<void> };
let tries: Try[];

const asked: Outcome = {
  kind: "asked",
  toolUseId: "toolu_1",
  question: { text: "Tea?", options: [] },
};

const feature = (id: string, changes: Partial<Feature> = {}): Feature => ({
  id,
  title: `Feature ${id}`,
  group: "ready",
  reason: null,
  body: `---\nid: ${id}\n---\ntext`,
  ...changes,
});

/** Lets the engine carry on with what has just been saved. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

const stages = Object.fromEntries(
  Stage.options.map((stage) => [
    stage,
    (run: Run, ctx: Context) =>
      new Promise<Outcome>((resolve) => {
        const end = (outcome: Outcome) => {
          resolve(outcome);
          return settle();
        };
        tries.push({ run, ctx, end });
      }),
  ]),
) as unknown as Stages;

/** What a new runner on the same data folder has. */
function newEngine(): Engine {
  return new Engine(db, stages, async () => {
    refreshes++;
    return { id: "example", features };
  });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dawnshift-engine-"));
  db = openDb(join(dir, "test.db"), "normal");
  now = 1_000_000_000;
  vi.spyOn(clock, "now").mockImplementation(() => now);
  features = [feature("F1.1"), feature("F1.2")];
  refreshes = 0;
  tries = [];
  engine = newEngine();
});

afterEach(() => {
  vi.restoreAllMocks();
  db.close();
  rmSync(dir, { recursive: true });
});

const read = (id = 1) => readRun(db, id)?.run;
const kinds = (id = 1) => readRun(db, id)?.events.map(({ kind }) => kind);
const signals = () => db.prepare("SELECT id FROM changes WHERE topic = 'run'").pluck().all();
const last = () => tries.at(-1) as Try;

async function start(): Promise<void> {
  await engine.start("example", "F1.1");
  await settle();
}

test("start saves the run with a copy of the feature, and its first stage begins", async () => {
  expect(await engine.start("example", "F1.1")).toEqual({ id: 1 });
  await settle();
  expect(read()).toMatchObject({
    project_id: "example",
    feature_id: "F1.1",
    feature_title: "Feature F1.1",
    feature_body: "---\nid: F1.1\n---\ntext",
    stage: "build",
    status: "running",
    started_at: now,
    ended_at: null,
  });
  expect(kinds()).toEqual(["started"]);
  expect(signals()).toEqual(["1"]);
  expect(tries.map(({ run }) => run)).toEqual([read()]);
});

test("start refuses a feature that is not ready, and what is not there", async () => {
  features = [
    feature("F1.1", { group: "not_ready", reason: "waits for F1.2" }),
    feature("F1.2", { group: "done" }),
  ];
  for (const [project, id, reason] of [
    ["example", "F1.1", "F1.1 is not ready: waits for F1.2"],
    ["example", "F1.2", "F1.2 is done already"],
    ["example", "F1.3", "example has no feature F1.3"],
    ["other", "F1.1", "there is no project other"],
  ] as const) {
    await expect(engine.start(project, id)).rejects.toThrow(reason);
  }
  expect(openRun(db)).toBeUndefined();
  expect(signals()).toEqual([]);
});

test("two starts at once make one run, and the second is told which", async () => {
  const [first, second] = await Promise.allSettled([
    engine.start("example", "F1.1"),
    engine.start("example", "F1.2"),
  ]);
  expect(first).toEqual({ status: "fulfilled", value: { id: 1 } });
  expect(second).toMatchObject({
    status: "rejected",
    reason: new Error("run 1 is still open: F1.1 Feature F1.1"),
  });
  expect(db.prepare("SELECT count(*) FROM runs").pluck().get()).toBe(1);
});

/** An engine whose reads of the project take until the test lets go of them, and a run in `merge`. */
async function mergingWithSlowReads(): Promise<{ letGo: () => void }> {
  let held: Promise<void> | undefined;
  let letGo = () => {};
  engine = new Engine(db, stages, async () => {
    const read = features;
    await held;
    return { id: "example", features: read };
  });
  await start();
  for (const kind of ["done", "done", "done", "merging"] as const) await last().end({ kind });
  held = new Promise((resolve) => {
    letGo = resolve;
  });
  return { letGo };
}

test("a start sent while a run is open is refused, though that run merges in the meantime", async () => {
  const { letGo } = await mergingWithSlowReads();
  const refused = expect(engine.start("example", "F1.1")).rejects.toThrow(
    "run 1 is still open: F1.1 Feature F1.1",
  );
  features = [feature("F1.1", { group: "done" }), feature("F1.2")];
  await last().end({ kind: "merged" });
  letGo();
  await refused;
  await settle();
  expect(read()?.status).toBe("merged");
  expect(read(2)).toBeUndefined();
});

test("a start reads the project again when a stopped run turns out to be merged during its read", async () => {
  const { letGo } = await mergingWithSlowReads();
  engine.stop(1);
  const refused = expect(engine.start("example", "F1.1")).rejects.toThrow("F1.1 is done already");
  features = [feature("F1.1", { group: "done" }), feature("F1.2")];
  await last().end({ kind: "merged" });
  letGo();
  await refused;
  await settle();
  expect(read()?.status).toBe("merged");
  expect(read(2)).toBeUndefined();
});

test("a run goes from stage to stage, and each change is signalled", async () => {
  await start();
  const steps: [Outcome, Stage][] = [
    [{ kind: "done" }, "review"],
    [{ kind: "findings", findings: ["a name is wrong"] }, "fix"],
    [{ kind: "done" }, "review"],
    [{ kind: "done" }, "publish"],
    [{ kind: "done" }, "checks"],
    [{ kind: "findings", findings: ["a check failed"] }, "fix"],
    [{ kind: "nothing_to_fix", reason: "the network was down" }, "checks"],
    [{ kind: "behind" }, "publish"],
    [{ kind: "done" }, "checks"],
    [{ kind: "merging" }, "merge"],
    [{ kind: "merging" }, "merge"],
  ];
  for (const [index, [outcome, stage]] of steps.entries()) {
    await last().end(outcome);
    expect(tries.length, `after ${index + 1}`).toBe(index + 2);
    expect(last().run.stage, `after ${index + 1}`).toBe(stage);
  }
  await last().end({ kind: "merged" });
  expect(read()).toMatchObject({ status: "merged", fix_rounds: 2, ended_at: now });
  expect(kinds()).toEqual([
    "started",
    ...steps.slice(0, -1).map(([{ kind }]) => kind),
    // The second `merging` changed nothing.
    "merged",
  ]);
  expect(signals().length).toBe(steps.length + 1);
  expect(tries.length).toBe(steps.length + 1);
});

test("a stage can save about its run, add events and read them", async () => {
  await start();
  const { ctx, end } = last();
  ctx.save({ session_id: "abc", sent_back: 1 });
  ctx.note("Tests pass", "12 of them");
  expect(read()).toMatchObject({ session_id: "abc", sent_back: 1, stage: "build" });
  expect(ctx.events()).toMatchObject([
    { kind: "started" },
    { kind: "note", stage: "build", text: "Tests pass", detail: "12 of them" },
  ]);
  expect(signals().length).toBe(3);
  await end({ kind: "done" });
  expect(last().run).toMatchObject({ stage: "review", session_id: "abc", sent_back: 0 });
});

test.each<Outcome>([{ kind: "done" }, { kind: "failed", reason: "took too long" }])(
  "a try that ended as $kind can no longer save about its run",
  async (outcome) => {
    await start();
    const { ctx, end } = last();
    expect(ctx.signal.aborted).toBe(false);
    await end(outcome);
    const after = readRun(db, 1);
    expect(() => ctx.save({ session_id: "old", sent_back: 1 })).toThrow("this try is over");
    expect(() => ctx.note("Still here")).toThrow("this try is over");
    expect(ctx.signal.aborted).toBe(true);
    expect(readRun(db, 1)).toEqual(after);
  },
);

test("a usage limit waits for its reset, and the same stage goes on", async () => {
  await start();
  await last().end({ kind: "done" });
  await last().end({ kind: "usage_limit", resumeAt: now + 90 * MINUTE });
  expect(read()).toMatchObject({ status: "waiting_usage", resume_at: now + 90 * MINUTE });
  now += 90 * MINUTE - 1;
  engine.look();
  await settle();
  expect(tries.length, "too early").toBe(2);
  now += 1;
  engine.look();
  await settle();
  expect(tries.length).toBe(3);
  expect(last().run).toMatchObject({ stage: "review", status: "running", resume_at: null });
});

test("a stage that fails is tried after 1 and 5 minutes, also with a new runner each time, and then stuck", async () => {
  await start();
  for (const wait of [1, 5]) {
    const count = tries.length;
    await last().end({ kind: "failed", reason: "no network" });
    engine = newEngine();
    now += wait * MINUTE - 1;
    engine.look();
    await settle();
    expect(tries.length, `before ${wait}`).toBe(count);
    now += 1;
    engine.look();
    // A look while a try is under way starts no second one.
    engine.look();
    await settle();
    expect(tries.length, `after ${wait}`).toBe(count + 1);
    expect(last().run.stage).toBe("build");
  }
  await last().end({ kind: "failed", reason: "still no network" });
  expect(read()).toMatchObject({ status: "stuck", reason: "still no network" });
  now += 60 * MINUTE;
  engine.look();
  await settle();
  expect(tries.length).toBe(3);

  engine.resume(1, "retry");
  await settle();
  expect(tries.length).toBe(4);
  expect(last().run).toMatchObject({ stage: "build", status: "running", attempts: 0 });
});

test("a runner that ends during a try does not use one up", async () => {
  await start();
  for (const _ of [1, 2, 3, 4]) {
    engine = newEngine();
    engine.look();
  }
  expect(tries.length).toBe(5);
  expect(read()).toMatchObject({ status: "running", attempts: 0 });
});

test("a stage that throws that it is stuck gets no second try", async () => {
  engine = new Engine(
    db,
    {
      ...stages,
      build: async () => {
        throw new Stuck("the container is not closed: it reached this computer");
      },
    },
    async () => ({ id: "example", features }),
  );
  await start();
  expect(read()).toMatchObject({
    status: "stuck",
    attempts: 0,
    reason: "the container is not closed: it reached this computer",
  });
});

test("a stage that throws has failed", async () => {
  engine = new Engine(
    db,
    {
      ...stages,
      build: () => {
        throw new Error("no such file");
      },
    },
    async () => ({ id: "example", features }),
  );
  await start();
  expect(read()).toMatchObject({ status: "running", attempts: 1, resume_at: now + MINUTE });
  expect(readRun(db, 1)?.events.at(-1)).toMatchObject({ kind: "failed", detail: "no such file" });
});

test("an outcome that its stage cannot have makes the run stuck", async () => {
  await start();
  await last().end({ kind: "merged" });
  expect(read()).toMatchObject({
    status: "stuck",
    stage: "build",
    reason: "the build stage cannot end with merged",
  });
  engine.resume(1, "retry");
  await settle();
  await last().end({ kind: "done" });
  await last().end({ kind: "findings", findings: ["a name is wrong"] });
  await last().end({ kind: "nothing_to_fix", reason: "it is fine" });
  expect(read()?.reason).toBe("the fix stage cannot end with nothing_to_fix");
});

test.each<Outcome>([
  { kind: "done" },
  { kind: "failed", reason: "aborted" },
  { kind: "stuck", reason: "aborted" },
])("Stop ends the run, and a late $kind changes nothing", async (outcome) => {
  await start();
  const late = last();
  engine.stop(1);
  const stopped = readRun(db, 1);
  expect(stopped?.run).toMatchObject({ status: "stopped", stop_requested: 1, ended_at: now });
  expect(late.ctx.signal.aborted).toBe(true);
  expect(() => late.ctx.save({ head_sha: "abc" })).toThrow("the run was stopped");
  expect(() => late.ctx.note("Still here")).toThrow("the run was stopped");

  // The next run is not held up by the old try, nor touched by it.
  await engine.start("example", "F1.2");
  await settle();
  const other = readRun(db, 2);
  now += MINUTE;
  await late.end(outcome);
  expect(readRun(db, 1)).toEqual(stopped);
  expect(readRun(db, 2)).toEqual(other);
  expect(tries.length).toBe(2);
});

test("a stopped run whose pull request merged is merged", async () => {
  await start();
  for (const kind of ["done", "done", "done", "merging"] as const) await last().end({ kind });
  engine.stop(1);
  expect(refreshes, "one for start, one for the stop").toBe(2);
  await last().end({ kind: "merged" });
  expect(refreshes, "the merge changes the list too").toBe(3);
  expect(read()).toMatchObject({ status: "merged", stop_requested: 1, ended_at: now });
  expect(kinds()?.slice(-2)).toEqual(["stopped", "merged"]);
});

test("Stop works while the run waits, and asking twice is no error", async () => {
  await start();
  await last().end(asked);
  engine.stop(1);
  engine.stop(1);
  expect(read()?.status).toBe("stopped");
  expect(kinds()).toEqual(["started", "asked", "stopped"]);
  expect(() => engine.stop(7)).toThrow("there is no run 7");
  expect(() => engine.resume(1, "retry")).toThrow("run 1 is stopped, not stuck");
});

test("the project is read again once when a run ends, and not before", async () => {
  await start();
  await last().end({ kind: "stuck", reason: "no access" });
  expect(refreshes, "the one of start").toBe(1);
  engine.stop(1);
  await settle();
  expect(refreshes).toBe(2);
  engine.stop(1);
  await settle();
  expect(refreshes).toBe(2);

  await engine.start("example", "F1.1");
  await settle();
  for (const kind of ["done", "done", "done", "merged"] as const) await last().end({ kind });
  expect(read(2)?.status).toBe("merged");
  expect(refreshes).toBe(4);
});

test("a refresh that fails when a run ends is reported, and the run has ended all the same", async () => {
  const report = vi.spyOn(console, "error").mockImplementation(() => {});
  await start();
  engine = new Engine(db, stages, () => Promise.reject(new Error("no network")));
  engine.stop(1);
  await settle();
  expect(read()?.status).toBe("stopped");
  expect(report).toHaveBeenCalledWith("no network");
});

test("a resume that is part of a larger write starts nothing when that write fails", async () => {
  await start();
  await last().end(asked);
  const resume = (fail: boolean) => () =>
    write(db, () => {
      engine.resume(1, "answer");
      if (fail) throw new Error("no");
    });
  expect(resume(true)).toThrow("no");
  await settle();
  expect(read()?.status).toBe("waiting_answer");
  expect(tries.length).toBe(1);
  resume(false)();
  await settle();
  expect(tries.length).toBe(2);
});

test("a run's workspace is removed once it has ended and no stage works in it any more", async () => {
  const removed: [number, string][] = [];
  const refreshed = async () => ({ id: "example", features });
  engine = new Engine(db, stages, refreshed, async ({ id, status }) => {
    removed.push([id, status]);
  });
  await start();
  engine.stop(1);
  await settle();
  expect(removed, "its stage has not ended yet").toEqual([]);
  await last().end({ kind: "done" });
  expect(removed).toEqual([[1, "stopped"]]);

  await start();
  await last().end(asked);
  expect(removed.length).toBe(1);
  engine.stop(2);
  await settle();
  expect(removed.slice(1)).toEqual([[2, "stopped"]]);

  await start();
  for (const kind of ["done", "done", "done"] as const) await last().end({ kind });
  engine.stop(3);
  await last().end({ kind: "merged" });
  expect(removed.slice(2)).toEqual([[3, "merged"]]);
});

test("a workspace that cannot be removed is reported, and the next run can start", async () => {
  const report = vi.spyOn(console, "error").mockImplementation(() => {});
  engine = new Engine(
    db,
    stages,
    async () => ({ id: "example", features }),
    () => Promise.reject(new Error("the disk is gone")),
  );
  await start();
  await last().end(asked);
  engine.stop(1);
  await settle();
  expect(report).toHaveBeenCalledWith("the workspace of run 1 is still there: the disk is gone");
  await start();
  expect(read(2)?.status).toBe("running");
});

describe("the pull request of a stopped run", () => {
  /** The looks at GitHub, each of which lasts until the test ends it. */
  let looks: { run: Run; end: (left: Left | Error) => Promise<void> }[];
  const withLooks = () =>
    new Engine(
      db,
      stages,
      async () => ({ id: "example", features }),
      async () => {},
      (run) =>
        new Promise((resolve, reject) => {
          const end = (left: Left | Error) => {
            if (left instanceof Error) reject(left);
            else resolve(left);
            return settle();
          };
          looks.push({ run, end });
        }),
    );
  const look = () => looks.at(-1) as (typeof looks)[number];
  const events = (id = 1) => readRun(db, id)?.events.slice(-1);

  beforeEach(() => {
    looks = [];
    engine = withLooks();
  });

  test("is closed once no stage is at work any more, and that is noted once", async () => {
    await start();
    for (const kind of ["done", "done"] as const) await last().end({ kind });
    engine.stop(1);
    await settle();
    expect(looks, "the stage may still open one").toEqual([]);
    await last().end({ kind: "failed", reason: "aborted" });
    expect(looks.map(({ run }) => run)).toMatchObject([{ id: 1, status: "stopped" }]);
    engine.look();
    await settle();
    expect(looks).toHaveLength(1);
    await look().end({ kind: "closed", number: 7 });
    expect(events()).toMatchObject([{ kind: "closed", text: "Closed the pull request #7" }]);
    expect(refreshes, "nothing in the project changed").toBe(0);

    now += 60 * MINUTE;
    engine.look();
    engine = withLooks();
    engine.look();
    await settle();
    expect(looks).toHaveLength(1);
  });

  test("is not looked for when no stage has sent anything", async () => {
    await start();
    await last().end({ kind: "done" });
    await last().end(asked);
    engine.stop(1);
    await settle();
    engine = withLooks();
    engine.look();
    await settle();
    expect(looks).toEqual([]);
  });

  test("is looked for when the run was back with a fixer, and there may be none", async () => {
    await start();
    for (const kind of ["done", "done"] as const) await last().end({ kind });
    await last().end({ kind: "findings", findings: ["it conflicts"] });
    await last().end({ kind: "stuck", reason: "no luck" });
    engine.stop(1);
    await settle();
    await look().end({ kind: "closed", number: null });
    expect(events()).toMatchObject([
      { kind: "closed", text: "There was no pull request to close" },
    ]);
  });

  test("is tried again after a minute when GitHub does not answer, also by a new runner", async () => {
    const report = vi.spyOn(console, "error").mockImplementation(() => {});
    await start();
    for (const kind of ["done", "done"] as const) await last().end({ kind });
    await last().end({ kind: "stuck", reason: "no luck" });
    engine.stop(1);
    await settle();
    await look().end(new Error("HTTP 502"));
    expect(report).toHaveBeenCalledWith("the pull request of run 1 is still open: HTTP 502");
    expect(read()?.status).toBe("stopped");
    now += MINUTE - 1;
    engine.look();
    await settle();
    expect(looks).toHaveLength(1);
    now += 1;
    engine.look();
    engine.look();
    await settle();
    expect(looks).toHaveLength(2);

    // The next run does not wait for that.
    await engine.start("example", "F1.2");
    engine = withLooks();
    engine.look();
    await settle();
    expect(looks).toHaveLength(3);
    await look().end({ kind: "closed", number: 7 });
    expect(events()).toMatchObject([{ kind: "closed" }]);
    expect(read(2)?.status).toBe("running");
  });

  test("had merged: the run is merged, with what there is to say", async () => {
    await start();
    for (const kind of ["done", "done", "done"] as const) await last().end({ kind });
    engine.stop(1);
    await last().end({ kind: "failed", reason: "aborted" });
    await look().end({ kind: "merged", reason: "a line differs" });
    expect(read()).toMatchObject({
      ...{ status: "merged", stop_requested: 1, reason: "a line differs" },
    });
    expect(kinds()?.slice(-2)).toEqual(["stopped", "merged"]);
    engine.look();
    await settle();
    expect(looks).toHaveLength(1);
  });
});
