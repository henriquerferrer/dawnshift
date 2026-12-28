// The app or the runner of questions.test.ts and restart.test.ts, in a process of its own.
import { clock } from "../core/clock.ts";
import type { AnswerRequest } from "../core/contract.ts";
import { type Db, openDb } from "../core/db/open.ts";
import { answerQuestion, undoAnswer } from "../core/questions.ts";
import { Engine, type StageRunner } from "./loop/engine.ts";

/** `at` is when to do it, and `now` what the process takes the time to be. */
export type Request = { at: number; now: number } & (
  | { do: "answer"; answer: AnswerRequest }
  | { do: "undo"; id: number }
  | { do: "start" }
  | { do: "look" }
);

let asked = 0;
/** Asks the next question at once. */
const ask: StageRunner = async () => ({
  kind: "asked",
  toolUseId: `toolu_${++asked}`,
  question: { text: "Tea or coffee?", options: [] },
});

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

function handler(db: Db): (request: Request) => Promise<unknown> {
  const engine = new Engine(
    db,
    { build: ask, review: ask, fix: ask, publish: ask, checks: ask, merge: ask },
    async () => ({
      id: "example",
      features: [{ id: "F1.1", title: "Drinks", group: "ready", reason: null, body: "" }],
    }),
  );
  return async (request) => {
    clock.now = () => request.now;
    // Two processes are told the same moment, so that they really do collide.
    while (performance.timeOrigin + performance.now() < request.at);
    if (request.do === "answer") return answerQuestion(db, request.answer);
    if (request.do === "undo") return undoAnswer(db, request.id);
    if (request.do === "start") await engine.start("example", "F1.1");
    else engine.look();
    await settle();
    return null;
  };
}

if (process.send) {
  const handle = handler(openDb(process.argv[2] as string, "normal"));
  process.on("message", async (request: Request) => {
    process.send?.({ done: await handle(request), at: Date.now() });
  });
  process.on("disconnect", () => process.exit());
  process.send({ ready: true });
}
