// A runner for restart.test.ts. Its stages say when they are tried, and end as the parent tells them.
import { Stage } from "../../core/contract.ts";
import { startLoop } from "../main.ts";
import type { StageRunner, Stages } from "./engine.ts";
import type { Outcome } from "./machine.ts";

export type Tried = { run: number; stage: Stage };

const tell: StageRunner = (run) =>
  new Promise((resolve) => {
    process.once("message", (outcome: Outcome) => resolve(outcome));
    process.send?.({ run: run.id, stage: run.stage } satisfies Tried);
  });

startLoop(
  process.argv[2] as string,
  Object.fromEntries(Stage.options.map((stage) => [stage, tell])) as Stages,
  // Nothing here runs in a container.
  async () => {},
);

process.on("disconnect", () => process.exit());
