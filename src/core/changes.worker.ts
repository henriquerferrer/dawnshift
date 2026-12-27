// One of the two processes of changes.test.ts and commands.test.ts.
import { signal, watchChanges } from "./changes.ts";
import { claimCommand, withdrawCommand } from "./commands.ts";
import type { Signal, Topic } from "./contract.ts";
import { type Db, openDb, write } from "./db/open.ts";

export type Request =
  | { do: "signal"; topic: Topic; id: string; fail?: boolean }
  | { do: "claim"; at: number }
  | { do: "withdraw"; id: number; at: number };
/** `at` is when the change was saved, or when the watcher heard of it. */
export type Message =
  { ready: true } | { done: unknown; at: number } | { heard: Signal; at: number };

function handle(db: Db, request: Request): unknown {
  if (request.do === "signal") {
    try {
      write(db, () => {
        signal(db, request.topic, request.id);
        if (request.fail) throw new Error("no");
      });
      return "saved";
    } catch (error) {
      return (error as Error).message;
    }
  }
  // Both processes were told the same moment, so that they really do collide.
  while (Date.now() < request.at);
  if (request.do === "claim") return claimCommand(db)?.id ?? null;
  return withdrawCommand(db, request.id);
}

const send = (message: Message) => process.send?.(message);

if (process.send) {
  const db = openDb(process.argv[2] as string, "normal");
  watchChanges(db, (heard) => send({ heard, at: Date.now() }));
  process.on("message", (request: Request) => send({ done: handle(db, request), at: Date.now() }));
  process.on("disconnect", () => process.exit());
  send({ ready: true });
}
