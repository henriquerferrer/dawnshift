// A runner for main.test.ts that can carry out a few commands. It tells its parent what it does.
import { startRunner } from "./main.ts";

startRunner(process.argv[2] as string, {
  stop: (payload) => {
    process.send?.({ stop: payload });
    return process.argv.includes("hang") ? new Promise(() => {}) : "stopped";
  },
  start: () => {
    process.send?.({ start: true });
    return new Promise(() => {});
  },
  echo: (payload) => payload,
  nothing: () => undefined,
  circular: () => {
    const result: Record<string, unknown> = {};
    result.self = result;
    return result;
  },
  bigint: () => 1n,
  function: () => () => {},
  fail: async () => {
    throw new Error("it did not work");
  },
});

process.on("disconnect", () => process.exit());
