// Keeps the Mac from falling asleep while a run is open.
import { type ChildProcess, spawn } from "node:child_process";
import { clock } from "../core/clock.ts";
import type { Db } from "../core/db/open.ts";
import { openRun } from "../core/runs.ts";

/** Ends by itself when this process does, however that ends. */
export const CAFFEINATE = ["/usr/bin/caffeinate", "-i", "-w", `${process.pid}`] as const;

const MINUTE = 60_000;

export class KeepAwake {
  readonly #db: Db;
  readonly #command: readonly [string, ...string[]];
  #program: ChildProcess | undefined;
  /** When to start it again after it ended by itself, or could not start. */
  #notBefore = 0;

  constructor(db: Db, command: readonly [string, ...string[]] = CAFFEINATE) {
    this.#db = db;
    this.#command = command;
  }

  /** The process that keeps the Mac awake now. */
  get pid(): number | undefined {
    return this.#program?.pid;
  }

  /** Starts or ends that process, by whether a run is open. Belongs in a timer. */
  look(): void {
    if (openRun(this.#db)) this.#start();
    else this.#end();
  }

  #start(): void {
    if (this.#program || clock.now() < this.#notBefore) return;
    const [command, ...args] = this.#command;
    const program = spawn(command, args, { stdio: "ignore" });
    this.#program = program;
    const gone = () => {
      if (this.#program !== program) return;
      this.#program = undefined;
      this.#notBefore = clock.now() + MINUTE;
    };
    program.once("exit", gone);
    program.once("error", (error) => {
      console.error(`cannot keep the Mac awake: ${error.message}`);
      gone();
    });
  }

  #end(): void {
    const program = this.#program;
    this.#program = undefined;
    program?.kill();
  }
}
