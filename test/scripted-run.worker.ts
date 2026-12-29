// A runner whose stages are a process that does not end by itself, for the tests that need a run at
// work. The number of that process is in `stage.pid` in the data folder, and in `stage.image` the image
// of the container that a builder would have.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Stage } from "../src/core/contract.ts";
import { dataDir } from "../src/core/settings.ts";
import { agentArgs } from "../src/runner/container/container.ts";
import type { StageRunner, Stages } from "../src/runner/loop/engine.ts";
import { startLoop } from "../src/runner/main.ts";

const work: StageRunner = async (run, { signal }) => {
  const args = agentArgs(dataDir(), run, "builder", { folder: "build", args: ["true"] });
  writeFileSync(join(dataDir(), "stage.image"), args.at(-2) as string);
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { signal });
  child.on("error", () => {});
  writeFileSync(join(dataDir(), "stage.pid"), `${child.pid}`);
  await once(child, "exit");
  return { kind: "failed", reason: "the stage's process is gone" };
};

const stages = Object.fromEntries(Stage.options.map((stage) => [stage, work])) as Stages;
startLoop(dataDir(), stages, async () => {});
