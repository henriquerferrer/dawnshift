import type { StageRunner } from "../loop/engine.ts";
import { untilDecided } from "./checks.ts";
import type { Publishing } from "./pull-request.ts";

/** Waits until GitHub has merged. The driver asked it to, and is asked again until that is over. */
export const mergeStage =
  (parts: Publishing): StageRunner =>
  (run, ctx) =>
    untilDecided(parts, run, ctx);
