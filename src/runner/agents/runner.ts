// Starts a Claude agent in its container, follows it, and lets the same one go on later.
import type { ChildProcess } from "node:child_process";
import {
  type Options,
  query,
  type SDKMessage,
  type SDKRateLimitInfo,
  type SDKResultMessage,
  type SpawnedProcess,
  USAGE_LIMIT_ERROR_PREFIXES,
} from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { Question } from "../../core/contract.ts";
import type { Run } from "../../core/runs.ts";
import { claude } from "../../core/settings.ts";
import { checkContainer } from "../container/check.ts";
import { type Contained, inContainer, type Role } from "../container/container.ts";
import type { Context } from "../loop/engine.ts";
import { Stuck } from "../loop/machine.ts";
import { readFollowed, withFreshCheckout } from "../projects/checkout.ts";
import type { Project } from "../projects/project.ts";
import type { Command } from "../workspace/commits.ts";
import { projectOf } from "../workspace/folders.ts";
import { type Answer, ASK, askHook, ONE_AT_A_TIME, questionIn } from "./ask-hook.ts";

/** How the work of an agent ended. */
export type Ending<T = unknown> =
  | { kind: "finished"; data: T }
  | { kind: "asked"; toolUseId: string; question: Question }
  /** `resumeAt`: when the plan can be used again, or null when Claude did not say. */
  | { kind: "usage_limit"; resumeAt: number | null }
  | { kind: "failed"; reason: string };

export type AgentEvent<T = unknown> =
  /** The session has begun, or goes on. Saved at once, it can be resumed whatever happens next. */
  | { kind: "session"; id: string }
  /** Something for the run's events, in plain words. */
  | { kind: "note"; text: string; detail?: string }
  | Ending<T>;

export type AgentRequest<T = unknown> = {
  run: Run;
  role: Role;
  /** Where it works: `build`, unless said otherwise, or the `review-<n>` of this one review. */
  folder?: string;
  /** What a new session is told. */
  prompt: string;
  /**
   * What each session is told before anything else, a resumed one too, such as the text of
   * `renderPrompt`. It is given the project's CLAUDE.md, as it is at that start, and has to bring it.
   * Without this, the agent gets CLAUDE.md by itself.
   */
  brief?: (claudeMd: string) => string;
  /** The session to go on with. When it is gone, a new one starts with `prompt`. */
  resume?: string | null;
  /**
   * What a resumed session is told, such as why its work came back. "Go on", unless said otherwise.
   * A session that still waits for `answer` gets only that.
   */
  message?: string;
  /** The owner's answer to the question that the resumed session ended with. */
  answer?: Answer | undefined;
  /** What the agent has to hand in at the end. */
  schema: z.ZodType<T>;
  /** Ends the agent when it is aborted. */
  signal?: AbortSignal;
};

export interface AgentRunner {
  /**
   * The last event is the one `Ending`, and by then the agent's container is gone. Throws `Stuck`
   * when the container is not closed as it should be. No agent has started then.
   */
  run<T>(request: AgentRequest<T>): AsyncIterable<AgentEvent<T>>;
}

/** Saves what an agent does in its run, and returns how it ended. */
export async function follow<T>(
  events: AsyncIterable<AgentEvent<T>>,
  ctx: Pick<Context, "save" | "note">,
): Promise<Ending<T>> {
  for await (const event of events) {
    if (event.kind === "session") ctx.save({ session_id: event.id });
    else if (event.kind === "note") ctx.note(event.text, event.detail);
    else return event;
  }
  throw new Error("the agent did not say how it ended");
}

/** A process, and the container that it is in, if it is in one. */
type Started = ChildProcess & Partial<Pick<Contained, "gone">>;

/** What a test puts in the place of the real thing. */
type Parts = {
  query: typeof query;
  check: (dir: string, run: Run, role: Role, folder: string) => Promise<void>;
  start: (dir: string, run: Run, role: Role, command: Command) => Started;
  /** How long an agent may work at a stretch, in milliseconds, and in how many turns. */
  limits: { time: number; turns: number };
};

const REAL: Parts = {
  query,
  check: checkContainer,
  start: inContainer,
  limits: { time: 3 * 60 * 60_000, turns: 500 },
};

/** How long Claude Code has to end by itself once it has given its result. */
const TIME_TO_END = 30_000;

/** What a session is started with, or goes on with. */
type Begin = { resume?: string; prompt?: string; answer?: Answer };

/** How a session ended, when that is not the end of the request yet. */
type Unfinished = { kind: "gone" } | { kind: "nothing_said" };

export class ClaudeRunner implements AgentRunner {
  readonly #dir: string;
  readonly #parts: Parts;

  /** `dir` is the data folder. */
  constructor(dir: string, parts: Partial<Parts> = {}) {
    this.#dir = dir;
    this.#parts = { ...REAL, ...parts };
  }

  async *run<T>(request: AgentRequest<T>): AsyncGenerator<AgentEvent<T>> {
    let ending: Ending<T>;
    try {
      ending = yield* this.#work(request);
    } catch (error) {
      if (error instanceof Stuck) throw error;
      ending = { kind: "failed", reason: (error as Error).message };
    }
    yield ending;
  }

  async *#work<T>(request: AgentRequest<T>): AsyncGenerator<AgentEvent<T>, Ending<T>> {
    const { resume, answer, message, prompt } = request;
    if (resume) {
      const goOn = message ?? GO_ON;
      const next = answer ? { answer } : { prompt: goOn };
      let end = yield* this.#session(request, { resume, ...next });
      if (end.kind === "nothing_said" && answer) {
        // The session had the answer before its process died. It says nothing when it is told nothing.
        end = yield* this.#session(request, { resume, prompt: `${answered(answer)}\n\n${goOn}` });
      }
      if (end.kind === "nothing_said") return SAID_NOTHING;
      if (end.kind !== "gone") return end;
      yield { kind: "note", text: "The agent's session was gone, so a new one started" };
    }
    const more = resume ? [answer && answered(answer), message] : [];
    const whole = [prompt, ...more].filter(Boolean).join("\n\n");
    const end = yield* this.#session(request, { prompt: whole });
    return end.kind === "gone" || end.kind === "nothing_said" ? SAID_NOTHING : end;
  }

  /** Runs Claude Code once, in a container that is gone when this returns. */
  async *#session<T>(
    request: AgentRequest<T>,
    begin: Begin,
  ): AsyncGenerator<AgentEvent<T>, Ending<T> | Unfinished> {
    const { run, role, folder = "build", signal, schema, brief } = request;
    const { check, start, limits } = this.#parts;
    const claudeMd = await readClaudeMd(this.#dir, run);
    if (claudeMd === null) yield { kind: "note", text: NO_CLAUDE_MD };
    // The last thing before the start. What it found for an earlier one says nothing about now.
    await check(this.#dir, run, role, folder);
    signal?.throwIfAborted();

    const abort = new AbortController();
    const stop = () => abort.abort(signal?.reason);
    signal?.addEventListener("abort", stop);
    const hours = limits.time / (60 * 60_000);
    const tooLong = new Error(`the agent took too long: more than ${hours} hours`);
    const timers = [setTimeout(() => abort.abort(tooLong), limits.time)];
    const { hook, answered } = askHook(begin.answer);
    let child: Started | undefined;
    let complaint = "";
    let session = "";
    let limit: SDKRateLimitInfo | undefined;
    let result: SDKResultMessage | undefined;
    try {
      const messages = this.#parts.query({
        prompt: begin.prompt ?? nothing(),
        options: {
          ...optionsFor(role, rules(role, claudeMd ?? "", brief), hook),
          ...claude(this.#dir),
          ...(begin.resume && { resume: begin.resume }),
          outputFormat: { type: "json_schema", schema: jsonSchema(schema) },
          maxTurns: limits.turns,
          abortController: abort,
          pathToClaudeCodeExecutable: "claude",
          env: {},
          // Its `env` is not passed on: an agent's variables are a fixed list.
          spawnClaudeCodeProcess: ({ command, args }) => {
            const inRepo = ["sh", "-c", 'cd repo && exec "$@"', "sh", command, ...args] as const;
            child = start(this.#dir, run, role, { folder, args: [...inRepo] });
            child.stderr?.setEncoding("utf8").on("data", (text: string) => {
              complaint = (complaint + text).slice(-1000);
            });
            return child as SpawnedProcess;
          },
        },
      });
      for await (const message of messages) {
        if (message.type === "result") {
          result ??= message;
          // It still has to write its session down, and ends by itself after that.
          timers.push(setTimeout(() => abort.abort(), TIME_TO_END));
        } else if (message.session_id && message.session_id !== session) {
          session = message.session_id;
          yield { kind: "session", id: session };
        }
        limit = limitIn(message) ?? limit;
      }
    } catch (error) {
      // An error that is the result itself is thrown once more after it.
      if (!result) {
        if (abort.signal.aborted) throw abort.signal.reason;
        const said = complaint.trim();
        throw new Error(`${(error as Error).message}${said && `: ${said}`}`, { cause: error });
      }
    } finally {
      for (const timer of timers) clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      if (child) await ended(child);
    }
    if (result) return endingOf(result, limit, limits.turns, schema);
    return begin.answer && !answered() ? { kind: "nothing_said" } : SAID_NOTHING;
  }
}

const SAID_NOTHING = { kind: "failed", reason: "the agent ended without a result" } as const;

const GO_ON = "You were interrupted. Go on where you stopped.";

const answered = ({ question, text }: Answer) =>
  `You asked the owner this question:\n${question.text}\n\nThe owner's answer:\n${text}`;

/** The prompt of a session that goes on with the call it waits for. */
async function* nothing(): AsyncGenerator<never> {}

/** Ends the process, if it still runs, and waits until it and its container are gone. */
async function ended(child: Started): Promise<void> {
  if (!child.pid) return;
  if (child.exitCode === null && child.signalCode === null) {
    await new Promise<void>((done) => {
      child.once("exit", () => done());
      child.kill("SIGTERM");
    });
  }
  await child.gone;
}

const NO_CLAUDE_MD =
  "The project's CLAUDE.md leads to no file in the project, so the agent works without it";

/**
 * The project's own instructions, as they are on its default branch now. An empty text when it has
 * none, and null when its CLAUDE.md is a link that leads to none.
 */
async function readClaudeMd(dir: string, run: Run): Promise<string | null> {
  let project: Project;
  try {
    project = projectOf(dir, run);
  } catch (error) {
    // The check would say the same: another try does not repair `projects.json`.
    throw new Stuck((error as Error).message, { cause: error });
  }
  return withFreshCheckout(project, () => readFollowed(project, "CLAUDE.md"));
}

/** The JSON Schema of what the agent hands in, in the version that Claude Code reads. */
const jsonSchema = (schema: z.ZodType) =>
  z.toJSONSchema(schema, { target: "draft-7", io: "input" }) as Record<string, unknown>;

const LOOK = ["Read", "Glob", "Grep"];

const builds = (role: Role) => role === "builder" || role === "fixer";

/** What an agent of that role may do, and what it is told before its prompt. */
function optionsFor(role: Role, rules: string, hook: ReturnType<typeof askHook>["hook"]) {
  const all: Options = {
    // Nothing that a project or an earlier agent left is loaded: settings, hooks, plugins, skills,
    // MCP servers and CLAUDE.md files.
    settingSources: [],
    strictMcpConfig: true,
    settings: {
      autoMemoryEnabled: false,
      // A question can wait for longer than the 30 days after which sessions are removed.
      cleanupPeriodDays: 3650,
      // The work is over with the first result, so nothing may be left running for a second one.
      env: { CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1" },
    },
    settingsDelivery: "initialize",
    // Without a snapshot, a session that is resumed gets the rules as they are now.
    systemPrompt: {
      type: "preset",
      preset: "claude_code",
      append: rules,
      snapshot: false,
    },
    // A prompt can hold a project's text, in which `/` and `@` mean nothing special.
    verbatimPrompts: true,
  };
  // This mode refuses whatever is not in the list, instead of asking.
  if (!builds(role))
    return { ...all, tools: LOOK, allowedTools: LOOK, permissionMode: "dontAsk" } as const;
  return {
    ...all,
    tools: ["Bash", "Read", "Edit", "Write", "Glob", "Grep", ASK],
    permissionMode: "bypassPermissions",
    allowDangerouslySkipPermissions: true,
    // Claude Code offers the tool that asks only when there is such a function. The hook decides
    // about that tool. What else comes here is allowed: the container is what keeps it safe.
    canUseTool: async (name, input) =>
      name === ASK
        ? { behavior: "deny", message: ONE_AT_A_TIME }
        : { behavior: "allow", updatedInput: input },
    hooks: { PreToolUse: [{ matcher: ASK, hooks: [hook] }] },
  } satisfies Options;
}

/** Dawnshift's own rules, and then the project's. */
function rules(role: Role, claudeMd: string, brief: AgentRequest["brief"]): string {
  const ask = `When only the owner can decide something, ask with the ${ASK} tool: one question, with one choice. The answer can take days, and you go on from there.`;
  const own = [
    "You work for Dawnshift, on your own: nobody reads along.",
    builds(role)
      ? ask
      : "You can read and search files, and nothing else. Nobody can answer a question.",
  ];
  if (brief) return [...own, brief(claudeMd)].join("\n");
  if (!claudeMd.trim()) return own.join("\n");
  return [
    ...own,
    "Below is the project's own CLAUDE.md. Follow it where it fits your task. Where it disagrees with these rules or with the task that Dawnshift gives you, these rules and the task win.",
    `<project-claude-md>\n${claudeMd}\n</project-claude-md>`,
  ].join("\n");
}

/** What a message says about the plan's limits. */
function limitIn(message: SDKMessage): SDKRateLimitInfo | undefined {
  return message.type === "rate_limit_event" ? message.rate_limit_info : undefined;
}

/**
 * Whether Claude Code says that the plan is used up, such as "You've hit your session limit". Servers
 * that are busy give the same status, 429, and are worth another try soon.
 */
export function isUsageLimit(text: string): boolean {
  const lines = text.split("\n");
  return USAGE_LIMIT_ERROR_PREFIXES.some((start) => lines.some((line) => line.startsWith(start)));
}

function endingOf<T>(
  result: SDKResultMessage,
  limit: SDKRateLimitInfo | undefined,
  turns: number,
  schema: z.ZodType<T>,
): Ending<T> | Unfinished {
  const text = result.subtype === "success" ? result.result : result.errors.join("\n");
  const failed = (reason: string): Ending<T> => ({ kind: "failed", reason: reason.slice(0, 2000) });
  if (result.is_error) {
    if (/^No conversation found with session ID/m.test(text)) return { kind: "gone" };
    if (isUsageLimit(text)) {
      const seconds = limit?.status === "rejected" ? limit.resetsAt : undefined;
      return { kind: "usage_limit", resumeAt: seconds ? seconds * 1000 : null };
    }
  }
  if (result.subtype === "error_max_turns") {
    return failed(`the agent needed more than ${turns} turns`);
  }
  if (result.subtype !== "success" || result.is_error) {
    return failed(text || `the agent ended with ${result.subtype}`);
  }
  if (result.deferred_tool_use) {
    const { id, input } = result.deferred_tool_use;
    const question = questionIn(input);
    if (!question) return failed("the agent asked something that cannot be shown");
    return { kind: "asked", toolUseId: id, question };
  }
  if (result.structured_output === undefined) {
    return failed(`the agent did not hand in what it was asked for: ${text}`);
  }
  const { data, error } = schema.safeParse(result.structured_output);
  if (error) return failed(`the agent handed in something else: ${z.prettifyError(error)}`);
  return { kind: "finished", data };
}
