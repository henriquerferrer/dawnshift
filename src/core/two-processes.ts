// Starts the two real processes of changes.test.ts and commands.test.ts on one database.
import { type ChildProcess, fork } from "node:child_process";
import { once } from "node:events";
import type { Message, Request } from "./changes.worker.ts";

type Heard = Extract<Message, { heard: unknown }>;
type Done = Extract<Message, { done: unknown }>;

export class Worker {
  readonly heard: Heard[] = [];
  readonly #process: ChildProcess;
  readonly #ready: Promise<unknown>;

  constructor(path: string) {
    this.#process = fork(new URL("./changes.worker.ts", import.meta.url), [path], { execArgv: [] });
    this.#process.on("message", (message: Message) => {
      if ("heard" in message) this.heard.push(message);
    });
    this.#ready = once(this.#process, "message");
  }

  static async start(path: string): Promise<Worker> {
    const worker = new Worker(path);
    await worker.#ready;
    return worker;
  }

  ask(request: Request): Promise<Done> {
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
