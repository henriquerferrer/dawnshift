// A runner for docker.test.ts whose build stage works in a container, until it is killed.

import type { StageRunner } from "../loop/engine.ts";
import { startLoop } from "../main.ts";
import { inContainer, openGate } from "./container.ts";

const dir = process.argv[2] as string;

const build: StageRunner = async (run) => {
  await openGate(dir, run);
  const child = inContainer(dir, run, "builder", {
    folder: "build",
    args: ["sh", "-c", "echo works; exec sleep 600"],
  });
  child.stdout?.once("data", () => process.send?.("works"));
  return new Promise(() => {});
};

const other: StageRunner = async () => ({ kind: "stuck", reason: "not in this test" });
const stages = { build, review: other, fix: other, publish: other, checks: other, merge: other };
startLoop(dir, stages, async () => {});

process.on("disconnect", () => process.exit());
