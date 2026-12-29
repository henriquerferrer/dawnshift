import type { StageRunner } from "../loop/engine.ts";
import { BuildResult, renderPrompt } from "./render.ts";
import { NO_COMMIT, type Parts, work } from "./work.ts";

/** A builder writes the feature. */
export const buildStage =
  (parts: Parts): StageRunner =>
  (run, ctx) =>
    work(parts, run, ctx, {
      role: "builder",
      begins: "A builder starts on the feature",
      brief: (claudeMd) =>
        renderPrompt("builder", { feature: run.feature_body, claudeMd, answers: ctx.answers() }),
      schema: BuildResult,
      problems: (_, { isNew }) => (isNew ? [] : [NO_COMMIT]),
      report: ({ summary, tests, notes }) =>
        [summary, ...notes.map((note) => `Note: ${note}`), `Tests:\n${tests}`].join("\n\n"),
      outcome: () => ({ kind: "done" }),
    });
