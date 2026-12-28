// Starts real processes that share one database, for the tests that need two of them.
import { type ChildProcess, fork } from "node:child_process";
import { once } from "node:events";
import type { Message, Request } from "./changes.worker.ts";

type Heard = Extract<Message, { heard: unknown }>;
type Done = Extract<Message, { done: unknown }>;

const CHANGES = new URL("./changes.worker.ts", import.meta.url);

/** A process of the program `file`, which does what it is asked, one thing at a time. */
export class Worker<Asked extends object = Request> {
  readonly heard: Heard[] = [];
  readonly #process: ChildProcess;
  readonly #ready: Promise<unknown>;

  constructor(path: string, file = CHANGES) {
    this.#process = fork(file, [path], { execArgv: [] });
    this.#process.on("message", (message: Message) => {
      if ("heard" in message) this.heard.push(message);
    });
    this.#ready = once(this.#process, "message");
  }

  static async start<Asked extends object = Request>(
    path: string,
    file = CHANGES,
  ): Promise<Worker<Asked>> {
    const worker = new Worker<Asked>(path, file);
    await worker.#ready;
    return worker;
  }

  ask(request: Asked): Promise<Done> {
    return new Promise((resolve, reject) => {
      const died = () => reject(new Error("the process died"));
      const listen = (message: Message) => {
        if (!("done" in message)) return;
        this.#process.off("message", listen).off("exit", died);
        resolve(message);
      };
      this.#process.on("message", listen).on("exit", died);
      this.#process.send(request);
    });
  }

  async stop(): Promise<void> {
    if (this.#process.exitCode !== null || this.#process.signalCode !== null) return;
    this.#process.kill();
    await once(this.#process, "exit");
  }
}
