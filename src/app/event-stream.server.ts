import { watchChanges } from "../core/changes.ts";
import type { Signal } from "../core/contract.ts";
import type { Db } from "../core/db/open.ts";
import { RUNNER, runnerAlive } from "../core/runner-status.ts";

const KEEP_ALIVE_EVERY = 15_000;
const CHECK_RUNNER_EVERY = 1000;

/** The signals as server-sent events, from now until the reader goes away. */
export function eventStream(db: Db): ReadableStream<Uint8Array> {
  let stop = () => {};
  return new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder();
      const send = (text: string) => controller.enqueue(encoder.encode(text));
      const sendSignal = (signal: Signal) => send(`data: ${JSON.stringify(signal)}\n\n`);

      const unwatch = watchChanges(db, sendSignal);
      // A runner that dies cannot signal, so somebody has to look.
      let alive = runnerAlive(db);
      const check = setInterval(() => {
        const now = runnerAlive(db);
        if (now === alive) return;
        alive = now;
        sendSignal(RUNNER);
      }, CHECK_RUNNER_EVERY);
      const keepAlive = setInterval(() => send(": keep-alive\n\n"), KEEP_ALIVE_EVERY);
      stop = () => {
        unwatch();
        clearInterval(check);
        clearInterval(keepAlive);
      };
      // The page reads everything again when the stream opens, and it opens with the first bytes.
      // By now a change made after that read is one the watcher sees.
      send(": open\n\n");
    },
    cancel: () => stop(),
  });
}
