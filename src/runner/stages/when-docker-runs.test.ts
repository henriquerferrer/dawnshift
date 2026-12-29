import { expect, test, vi } from "vitest";
import type { Context } from "../loop/engine.ts";
import type { Outcome } from "../loop/machine.ts";
import { aRun } from "../workspace/fixture.ts";
import { whenDockerRuns } from "./when-docker-runs.ts";

const DONE: Outcome = { kind: "done" };

/** Runs a stage while Docker gives these answers, the last one again and again. */
function runStage(answers: (string | true)[], longest = 60_000) {
  const stop = new AbortController();
  const note = vi.fn();
  const stage = vi.fn(async () => DONE);
  const ask = vi.fn(async () => {
    const [answer] = answers.length > 1 ? answers.splice(0, 1) : answers;
    if (answer !== true) throw new Error(answer);
  });
  const ctx = { signal: stop.signal, note } as unknown as Context;
  const ended = whenDockerRuns(stage, { ask, longest, every: 5 })(aRun(), ctx);
  return { ended, stop, note, stage, ask };
}

test("a stage begins at once when Docker runs", async () => {
  const { ended, note, stage } = runStage([true]);
  expect(await ended).toBe(DONE);
  expect(stage).toHaveBeenCalledOnce();
  expect(note).not.toHaveBeenCalled();
});

test("a stage waits for a Docker that is starting, whatever that says, and tells so once", async () => {
  const { ended, note, stage, ask } = runStage([
    "Docker is not running",
    "docker version: 500",
    true,
  ]);
  expect(await ended).toBe(DONE);
  expect(ask).toHaveBeenCalledTimes(3);
  expect(stage).toHaveBeenCalledOnce();
  expect(note.mock.calls).toEqual([["Docker is not ready yet, so this waits for it"]]);
});

test("after the longest wait the stage begins, whose check then says what is wrong", async () => {
  const { ended, stage, ask } = runStage(["Docker is not running"], 50);
  expect(await ended).toBe(DONE);
  expect(ask.mock.calls.length).toBeGreaterThan(1);
  expect(stage).toHaveBeenCalledOnce();
});

test("a Docker that is not installed is not waited for", async () => {
  const { ended, note, ask } = runStage(["Docker is not installed"]);
  expect(await ended).toBe(DONE);
  expect(ask).toHaveBeenCalledOnce();
  expect(note).not.toHaveBeenCalled();
});

test("a Stop ends the wait, and the stage does not begin", async () => {
  const { ended, stop, note, stage } = runStage(["Docker is not running"]);
  await expect.poll(() => note.mock.calls.length).toBe(1);
  stop.abort(new Error("the run was stopped"));
  await expect(ended).rejects.toThrow();
  expect(stage).not.toHaveBeenCalled();
});
