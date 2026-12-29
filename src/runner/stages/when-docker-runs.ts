// After a restart of the Mac the runner is often there before Docker is.
import { setTimeout as pause } from "node:timers/promises";
import { docker } from "../container/docker.ts";
import type { StageRunner } from "../loop/engine.ts";

/** What a test puts in the place of the real thing. */
type Parts = {
  /** Rejects while Docker does not answer. */
  ask: () => Promise<unknown>;
  /** How long to wait for Docker, and how long between two tries, in milliseconds. */
  longest: number;
  every: number;
};

const REAL: Parts = {
  ask: () => docker("version", "--format", "{{.Server.Version}}"),
  longest: 5 * 60_000,
  every: 2000,
};

/**
 * The same stage, which begins once Docker answers. When that takes too long, or Docker is not
 * installed, it begins without, and its own check says what is wrong.
 */
export function whenDockerRuns(stage: StageRunner, given: Partial<Parts> = {}): StageRunner {
  const { ask, longest, every } = { ...REAL, ...given };
  return async (run, ctx) => {
    const end = Date.now() + longest;
    for (let isFirst = true; ; isFirst = false) {
      try {
        await ask();
        break;
      } catch (error) {
        if ((error as Error).message === "Docker is not installed" || Date.now() >= end) break;
      }
      if (isFirst) ctx.note("Docker is not ready yet, so this waits for it");
      await pause(every, undefined, { signal: ctx.signal });
    }
    ctx.signal.throwIfAborted();
    return stage(run, ctx);
  };
}
