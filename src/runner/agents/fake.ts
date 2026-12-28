// Stands in for Claude in the tests of what uses agents.
import type { AgentEvent, AgentRequest, AgentRunner } from "./runner.ts";

/** What one agent does. A function can also do its work, such as a commit in the workspace. */
export type Script =
  | readonly AgentEvent[]
  | ((request: AgentRequest) => readonly AgentEvent[] | Promise<readonly AgentEvent[]>);

export class FakeRunner implements AgentRunner {
  /** What it was asked to do, oldest first. */
  readonly requests: AgentRequest[] = [];
  readonly #scripts: Script[];

  /** Each agent plays the next script. */
  constructor(...scripts: Script[]) {
    this.#scripts = scripts;
  }

  /** Throws when the script does what a real agent does not. */
  async *run<T>(request: AgentRequest<T>): AsyncGenerator<AgentEvent<T>> {
    this.requests.push(request);
    const script = this.#scripts.shift();
    if (!script) throw new Error("no script is left for this agent");
    const events = typeof script === "function" ? await script(request) : script;
    const ends = events.map(({ kind }) => kind !== "session" && kind !== "note");
    if (!events.length || ends.indexOf(true) !== events.length - 1) {
      throw new Error("a script has to end once, with its last event");
    }
    for (const event of events) {
      if (event.kind === "finished") yield { ...event, data: request.schema.parse(event.data) };
      else yield event;
    }
  }
}
