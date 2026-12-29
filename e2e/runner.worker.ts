// A runner for project.spec.ts: the real one, but for its stages, which work until they are stopped.
import { Stage } from "../src/core/contract.ts";
import { createDataDir } from "../src/core/settings.ts";
import type { StageRunner, Stages } from "../src/runner/loop/engine.ts";
import { startLoop } from "../src/runner/main.ts";

const works: StageRunner = (_, { signal }) =>
  new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason));
  });

startLoop(
  createDataDir(),
  Object.fromEntries(Stage.options.map((stage) => [stage, works])) as Stages,
  // Nothing here runs in a container.
  async () => {},
);
