// A runner for install-service.test.ts. Its build stage is a process that does not end by itself, and
// whose number is in `stage.pid` in the data folder.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Stage } from "../src/core/contract.ts";
import { dataDir } from "../src/core/settings.ts";
import type { StageRunner, Stages } from "../src/runner/loop/engine.ts";
import { startLoop } from "../src/runner/main.ts";

const work: StageRunner = async (_, { signal }) => {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { signal });
  child.on("error", () => {});
  writeFileSync(join(dataDir(), "stage.pid"), `${child.pid}`);
  await once(child, "exit");
  return { kind: "failed", reason: "the stage's process is gone" };
};

const stages = Object.fromEntries(Stage.options.map((stage) => [stage, work])) as Stages;
startLoop(dataDir(), stages, async () => {});
