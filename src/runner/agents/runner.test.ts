// Claude Code is a script here: messages in the shapes that Claude's docs give them. What the real
// one does with the same options is in docker.test.ts.
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HookJSONOutput, Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";
import { openDb } from "../../core/db/open.ts";
import { type Run, readRun } from "../../core/runs.ts";
import { databasePath } from "../../core/settings.ts";
import type { Role } from "../container/container.ts";
import { Engine, type StageRunner, type Stages } from "../loop/engine.ts";
import { Stuck } from "../loop/machine.ts";
import type { Command } from "../workspace/commits.ts";
import { aRun, WorkFixture } from "../workspace/fixture.ts";
import { type AgentEvent, type AgentRequest, ClaudeRunner, follow } from "./runner.ts";

const SESSION = "75a04309-4f72-4ad8-8c19-11b0c952220a";
const Word = z.object({ word: z.string() });
type Call = { prompt: string | undefined; options: Options };
type Script = (call: Call) => AsyncGenerator<unknown>;

// Each test fetches from a repository, which a busy machine takes its time for.
vi.setConfig({ testTimeout: 30_000 });

let fixture: WorkFixture;
/** What happened, in order: a check, or the start of an agent. */
let steps: string[];
let calls: Call[];

beforeEach(() => {
  fixture = new WorkFixture();
  steps = [];
  calls = [];
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fixture.remove();
});

/** The part of the SDK that is used, playing one script after the other. */
function scripted(...scripts: Script[]) {
  async function* play({ prompt, options }: { prompt: unknown; options: Options }) {
    const call: Call = { prompt: undefined, options };
    if (typeof prompt === "string") call.prompt = prompt;
    else for await (const said of prompt as AsyncIterable<unknown>) call.prompt = `${said}`;
    steps.push("agent");
    calls.push(call);
    const script = scripts.shift();
    if (!script) throw new Error("no script is left");
    yield* script(call) as AsyncGenerator<SDKMessage>;
  }
  return play as unknown as typeof import("@anthropic-ai/claude-agent-sdk").query;
}

type Start = (dir: string, run: Run, role: Role, command: Command) => ChildProcess;

function runner(scripts: Script[], { start, ...limits }: { start?: Start; time?: number } = {}) {
  return new ClaudeRunner(fixture.dir, {
    query: scripted(...scripts),
    check: async (_dir, { id }, role, folder) => {
      steps.push(`check run ${id} ${role} ${folder}`);
    },
    ...(start && { start }),
    limits: { time: 60_000, turns: 500, ...limits },
  });
}

const request = (changes: Partial<AgentRequest<{ word: string }>> = {}) => ({
  run: aRun(),
  role: "builder" as const,
  prompt: "Build it",
  schema: Word,
  ...changes,
});

async function all<T>(events: AsyncIterable<AgentEvent<T>>): Promise<AgentEvent<T>[]> {
  const seen: AgentEvent<T>[] = [];
  for await (const event of events) seen.push(event);
  return seen;
}

const init = { type: "system", subtype: "init", session_id: SESSION, tools: [] };
const result = (changes: object = {}) => ({
  type: "result",
  subtype: "success",
  session_id: SESSION,
  is_error: false,
  num_turns: 1,
  stop_reason: "end_turn",
  result: "",
  ...changes,
});
const limited = (info: object) => ({
  type: "rate_limit_event",
  rate_limit_info: info,
  session_id: SESSION,
});
const failedRequest = (text: string, changes: object = {}) =>
  result({ is_error: true, api_error_status: 429, result: text, ...changes });

/** Says these messages, and throws afterwards when the result was an error, as the SDK does. */
const says = (...messages: object[]): Script =>
  async function* () {
    yield* messages;
    const last = messages.at(-1) as { is_error?: boolean } | undefined;
    if (last?.is_error) throw new Error("Claude Code returned an error result");
  };

const finishes = (word = "tea") => says(init, result({ structured_output: { word } }));

const option = (label: string) => ({ label, description: `${label} it is` });
const questions = (...texts: string[]) => ({
  questions: texts.map((question) => ({
    question,
    header: "Drink",
    options: [option("Tea"), option("Coffee")],
    multiSelect: false,
  })),
});
const TEA = "Tea or coffee?";

/** Calls the tool that asks, as the docs say it goes, and then does what the hook decides. */
async function* asks({ options }: Call, input: object, id = "toolu_1"): AsyncGenerator<unknown> {
  const decision = await decide(options, input, id);
  if (decision.permissionDecision === "defer") {
    const deferred_tool_use = { id, name: "AskUserQuestion", input };
    yield result({
      stop_reason: "tool_deferred",
      terminal_reason: "tool_deferred",
      deferred_tool_use,
    });
    return;
  }
  const { permissionDecision, permissionDecisionReason, updatedInput } = decision;
  heard.push(permissionDecision === "allow" ? updatedInput : permissionDecisionReason);
  yield result({ structured_output: { word: "carried on" } });
}
let heard: unknown[] = [];
beforeEach(() => {
  heard = [];
});

async function decide(options: Options, input: object, id: string) {
  const [{ matcher, hooks } = { matcher: "", hooks: [] }] = options.hooks?.PreToolUse ?? [];
  expect(matcher).toBe("AskUserQuestion");
  const call = {
    hook_event_name: "PreToolUse" as const,
    tool_name: "AskUserQuestion",
    tool_input: input,
    tool_use_id: id,
    session_id: SESSION,
    transcript_path: "",
    cwd: "/work/build/repo",
  };
  const said = await hooks[0]?.(call, id, { signal: new AbortController().signal });
  const output = (said as Exclude<HookJSONOutput, { async: true }>).hookSpecificOutput;
  if (output?.hookEventName !== "PreToolUse") throw new Error("the hook did not decide");
  return output;
}

const RESET = 1_798_837_200;
test.each<[string, object[], object]>([
  [
    "what it handed in",
    [result({ structured_output: { word: "tea" } })],
    { kind: "finished", data: { word: "tea" } },
  ],
  [
    "a plan that is used up, as an error in a result marked successful",
    [
      limited({ status: "rejected", resetsAt: RESET, rateLimitType: "five_hour" }),
      failedRequest("You've hit your session limit · resets 3:45pm"),
    ],
    { kind: "usage_limit", resumeAt: RESET * 1000 },
  ],
  [
    "a plan that is used up, with no time",
    [failedRequest("You've hit your weekly limit · resets Mon 12:00am")],
    { kind: "usage_limit", resumeAt: null },
  ],
  [
    "a plan that is used up, in a result marked as an error",
    [
      limited({ status: "rejected", resetsAt: RESET }),
      result({
        subtype: "error_during_execution",
        is_error: true,
        errors: ["You've hit your Opus limit · resets 3:45pm"],
      }),
    ],
    { kind: "usage_limit", resumeAt: RESET * 1000 },
  ],
  [
    "servers that are busy, which is not the plan",
    [
      limited({ status: "allowed", resetsAt: RESET }),
      failedRequest("API Error: Server is temporarily limiting requests (not your usage limit)"),
    ],
    { kind: "failed", reason: expect.stringContaining("temporarily limiting requests") },
  ],
  [
    "an error of Claude's servers",
    [failedRequest("API Error: 500", { api_error_status: 500 })],
    { kind: "failed", reason: expect.stringContaining("API Error: 500") },
  ],
  [
    "too many turns",
    [result({ subtype: "error_max_turns", is_error: true, errors: ["Reached maximum"] })],
    { kind: "failed", reason: "the agent needed more than 500 turns" },
  ],
  [
    "nothing in the form that was asked for",
    [
      result({
        subtype: "error_max_structured_output_retries",
        is_error: true,
        errors: ["no valid output"],
      }),
    ],
    { kind: "failed", reason: expect.stringContaining("no valid output") },
  ],
  [
    "a result without what it should hand in",
    [result({ stop_reason: "refusal", result: "I will not" })],
    { kind: "failed", reason: expect.stringContaining("I will not") },
  ],
  [
    "something else than it should hand in",
    [result({ structured_output: { word: 1 } })],
    { kind: "failed", reason: expect.stringContaining("word") },
  ],
  ["no result at all", [], { kind: "failed", reason: expect.any(String) }],
])("an agent ends once, with %s", async (_, messages, ending) => {
  const events = await all(runner([says(init, ...messages)]).run(request()));
  expect(events).toEqual([{ kind: "session", id: SESSION }, ending]);
});

// As the docs of Claude Code and of the SDK word it.
test.each([
  "You're out of usage credits · resets 8:37pm (UTC)",
  "You're out of extra usage · resets 3:45pm",
  "You've reached your Opus limit",
  "You've hit your team's shared budget · ask your admin to raise it",
  "Your org is out of usage · contact your admin",
])("a plan that is used up is not a failure when Claude Code says: %s", async (text) => {
  const info = limited({ status: "rejected", resetsAt: RESET, rateLimitType: "overage" });
  const events = await all(runner([says(init, info, failedRequest(text))]).run(request()));
  expect(events.at(-1)).toEqual({ kind: "usage_limit", resumeAt: RESET * 1000 });
});

test("a process that dies is a failure, with the end of what it said", async () => {
  const script: Script = async function* ({ options }) {
    const child = options.spawnClaudeCodeProcess?.({
      command: "claude",
      args: [],
      env: {},
      signal: new AbortController().signal,
    });
    yield init;
    await new Promise<void>((done) => child?.once("exit", () => done()));
    throw new Error("Claude Code process exited with code 3");
  };
  const start: Start = () => spawn("sh", ["-c", "echo no room left >&2; exit 3"]);
  const events = await all(runner([script], { start }).run(request()));
  expect(events.at(-1)).toEqual({
    kind: "failed",
    reason: "Claude Code process exited with code 3: no room left",
  });
});

test("each start has a check of its own just before it, also with a new runner", async () => {
  const checked = "check run 1 builder build";
  const first = runner([finishes(), finishes()]);
  await all(first.run(request()));
  await all(first.run(request({ resume: SESSION })));
  await all(runner([finishes()]).run(request({ resume: SESSION })));
  expect(steps).toEqual([checked, "agent", checked, "agent", checked, "agent"]);

  steps = [];
  const review = { role: "security_reviewer" as const, folder: "review-2" };
  await all(runner([finishes()]).run(request(review)));
  expect(steps).toEqual(["check run 1 security_reviewer review-2", "agent"]);
});

test("no agent starts when the check fails, and the run is stuck", async () => {
  const agents = new ClaudeRunner(fixture.dir, {
    query: scripted(finishes()),
    check: async () => {
      throw new Stuck("it reached this computer");
    },
  });
  await expect(all(agents.run(request()))).rejects.toThrow(Stuck);
  expect(calls).toEqual([]);
});

test("a change to allowedHosts in the middle of a run is seen by the next start", async () => {
  // The real check, which reads the project again.
  const agents = new ClaudeRunner(fixture.dir, { query: scripted(finishes()) });
  fixture.describe({ allowedHosts: ["github.com"] });
  await expect(all(agents.run(request()))).rejects.toThrow("github.com");
  expect(calls).toEqual([]);
});

/** Follows a request as a stage of a real engine does. Returns the run once the stage has ended. */
async function asStage(agents: ClaudeRunner, resume: (run: Run) => Partial<AgentRequest>) {
  const db = openDb(databasePath(fixture.dir), "normal");
  const stage: StageRunner = async (run, ctx) => {
    const ending = await follow(
      agents.run({ ...request(), ...resume(run), run, signal: ctx.signal }),
      ctx,
    );
    // What the run does with it is for the stages to say.
    return { kind: "stuck", reason: JSON.stringify(ending) };
  };
  const feature = { id: "F1.1", title: "A", group: "ready" as const, reason: null, body: "" };
  const names = ["build", "review", "fix", "publish", "checks", "merge"] as const;
  const stages = Object.fromEntries(names.map((name) => [name, stage])) as unknown as Stages;
  const engine = new Engine(db, stages, async () => ({ id: "example", features: [feature] }));
  try {
    if (readRun(db, 1)) engine.resume(1, "retry");
    else await engine.start("example", "F1.1");
    await expect.poll(() => readRun(db, 1)?.run.status, { timeout: 20_000 }).toBe("stuck");
    return readRun(db, 1) as NonNullable<ReturnType<typeof readRun>>;
  } finally {
    db.close();
  }
}

test("an agent that is killed after its first message is resumed by the next call", async () => {
  const killed: Script = async function* () {
    yield init;
    throw new Error("Claude Code process terminated by signal SIGKILL");
  };
  const { run } = await asStage(runner([killed]), () => ({}));
  expect(run.session_id).toBe(SESSION);
  expect(run.reason).toContain("SIGKILL");
  expect(calls[0]?.options).not.toHaveProperty("resume");
  expect(calls[0]?.prompt).toBe("Build it");

  await asStage(runner([finishes()]), ({ session_id }) => ({ resume: session_id }));
  expect(calls).toHaveLength(2);
  expect(calls[1]?.options.resume).toBe(SESSION);
  // It has the prompt already.
  expect(calls[1]?.prompt).not.toContain("Build it");
  expect(calls[1]?.prompt).toBeTruthy();
});

test("a resumed agent is told what the caller has to say", async () => {
  const told = request({ resume: SESSION, message: "Nothing was committed" });
  await all(runner([finishes()]).run(told));
  expect(calls[0]?.prompt).toBe("Nothing was committed");
});

const GONE = `No conversation found with session ID: ${SESSION}`;
const gone = says(
  result({
    subtype: "error_during_execution",
    is_error: true,
    num_turns: 0,
    errors: [GONE],
    startup_failure_reason: "resume_target_not_found",
  }),
);
const answer = {
  toolUseId: "toolu_1",
  question: { text: TEA, options: [option("Tea"), option("Coffee")] },
  text: 'Neither: "cocoa", please\n',
};

test("when the session is gone, a new agent starts with the question and the answer", async () => {
  const other = "0f0e0d0c-0000-4000-8000-000000000001";
  const starts = says({ ...init, session_id: other }, result({ structured_output: { word: "x" } }));
  const { run, events } = await asStage(runner([gone, starts]), () => ({
    resume: SESSION,
    answer,
  }));
  expect(run.session_id).toBe(other);
  expect(steps.map((step) => step.split(" ")[0])).toEqual(["check", "agent", "check", "agent"]);
  expect(calls[1]?.options).not.toHaveProperty("resume");
  for (const text of ["Build it", TEA, answer.text]) expect(calls[1]?.prompt).toContain(text);
  const notes = events.filter(({ kind }) => kind === "note").map(({ text }) => text);
  expect(notes).toEqual([expect.stringContaining("a new one started")]);
});

test("when the session is gone, a new agent also hears what the resumed one was to be told", async () => {
  const told = request({ resume: SESSION, message: "Nothing was committed" });
  await all(runner([gone, finishes()]).run(told));
  expect(calls[1]?.prompt).toMatch(/^Build it.*Nothing was committed$/s);
});

test("a question ends the work", async () => {
  const script: Script = async function* (call) {
    yield init;
    yield* asks(call, questions(TEA));
  };
  expect(await all(runner([script]).run(request()))).toEqual([
    { kind: "session", id: SESSION },
    { kind: "asked", toolUseId: "toolu_1", question: answer.question },
  ]);
});

test("the answer goes to the call that asked, word for word, and nothing else is said", async () => {
  const script: Script = (call) => asks(call, questions(TEA));
  const events = await all(runner([script]).run(request({ resume: SESSION, answer })));
  expect(calls[0]?.options.resume).toBe(SESSION);
  expect(calls[0]?.prompt).toBeUndefined();
  expect(heard).toEqual([{ ...questions(TEA), answers: { [TEA]: answer.text } }]);
  expect(events.at(-1)).toEqual({ kind: "finished", data: { word: "carried on" } });
});

test("an answer is for its own question only", async () => {
  const script: Script = (call) => asks(call, questions("Milk?"), "toolu_2");
  const events = await all(runner([script]).run(request({ resume: SESSION, answer })));
  expect(events.at(-1)).toMatchObject({ kind: "asked", toolUseId: "toolu_2" });
});

test("an answer that the session has already is said again, so that the work goes on", async () => {
  // Without a call that waits, and with nothing said, Claude Code ends without a word.
  const agents = runner([says(), finishes()]);
  const events = await all(agents.run(request({ resume: SESSION, answer })));
  expect(events.at(-1)).toMatchObject({ kind: "finished" });
  expect(calls[1]?.options.resume).toBe(SESSION);
  expect(calls[1]?.prompt).toContain(TEA);
  expect(calls[1]?.prompt).toContain(answer.text);
});

test("an agent whose work came back hears why, also when it had an answer before that", async () => {
  const told = request({ resume: SESSION, answer, message: "Nothing was committed" });
  await all(runner([says(), finishes()]).run(told));
  expect(calls[1]?.options.resume).toBe(SESSION);
  expect(calls[1]?.prompt).toContain(answer.text);
  expect(calls[1]?.prompt).toMatch(/Nothing was committed$/);
  expect(calls[1]?.prompt).not.toContain("interrupted");
});

test.each([
  ["two questions", questions(TEA, "Milk?")],
  ["no question", questions()],
  [
    "several choices",
    { questions: questions(TEA).questions.map((each) => ({ ...each, multiSelect: true })) },
  ],
])("a call with %s is refused, and the agent carries on", async (_, input) => {
  const events = await all(runner([(call) => asks(call, input)]).run(request()));
  expect(heard).toEqual([expect.stringContaining("one question at a time")]);
  expect(events.at(-1)).toEqual({ kind: "finished", data: { word: "carried on" } });
});

test.each(["reviewer", "security_reviewer"] as const)(
  "a %s can read and search, and nothing else",
  async (role) => {
    await all(runner([finishes()]).run(request({ role, folder: "review-1" })));
    const { options } = calls[0] as Call;
    expect(options.tools).toEqual(["Read", "Glob", "Grep"]);
    expect(options.allowedTools).toEqual(["Read", "Glob", "Grep"]);
    // Which refuses what is not allowed above.
    expect(options.permissionMode).toBe("dontAsk");
    for (const name of ["hooks", "canUseTool", "mcpServers", "allowDangerouslySkipPermissions"]) {
      expect(options).not.toHaveProperty(name);
    }
  },
);

test.each(["builder", "fixer"] as const)(
  "a %s runs commands without asking for permission, and has no web tools",
  async (role) => {
    await all(runner([finishes()]).run(request({ role })));
    const { options } = calls[0] as Call;
    expect(options.tools).toEqual([
      ...["Bash", "Read", "Edit", "Write", "Glob", "Grep"],
      "AskUserQuestion",
    ]);
    expect(options.permissionMode).toBe("bypassPermissions");
    // The docs offer the tool that asks only to a session with one of these.
    const allowed = { behavior: "allow", updatedInput: { command: "rm -rf ~" } };
    const context = { signal: new AbortController().signal, toolUseID: "1", requestId: "1" };
    expect(await options.canUseTool?.("Bash", { command: "rm -rf ~" }, context)).toEqual(allowed);
  },
);

test("a question that gets past the hook is refused, because nobody would see it", async () => {
  await all(runner([finishes()]).run(request()));
  const context = { signal: new AbortController().signal, toolUseID: "1", requestId: "1" };
  const said = await calls[0]?.options.canUseTool?.("AskUserQuestion", questions(TEA), context);
  const message = expect.stringContaining("one question at a time");
  expect(said).toEqual({ behavior: "deny", message });
});

test.each(["builder", "reviewer"] as const)(
  "nothing of a project is loaded for a %s",
  async (role) => {
    const folder = role === "builder" ? "build" : "review-1";
    await all(runner([finishes()]).run(request({ role, folder })));
    expect(calls[0]?.options).toMatchObject({ settingSources: [], strictMcpConfig: true });
    expect(calls[0]?.options).not.toHaveProperty("plugins");
  },
);

test("Claude Code starts in the clone, in the agent's container, without the runner's environment", async () => {
  vi.stubEnv("ANTHROPIC_API_KEY", "secret");
  const commands: unknown[] = [];
  const start: Start = (dir, run, role, command) => {
    commands.push([dir, run.id, role, command]);
    return spawn("true");
  };
  const script: Script = async function* ({ options }) {
    expect(options.env).toEqual({});
    options.spawnClaudeCodeProcess?.({
      command: options.pathToClaudeCodeExecutable as string,
      args: ["--resume=1", "a b"],
      env: { ANTHROPIC_API_KEY: "secret" },
      signal: new AbortController().signal,
    });
    yield result({ structured_output: { word: "x" } });
  };
  const review = { role: "reviewer" as const, folder: "review-3" };
  await all(runner([script], { start }).run(request(review)));
  const args = ["sh", "-c", 'cd repo && exec "$@"', "sh", "claude", "--resume=1", "a b"];
  expect(commands).toEqual([[fixture.dir, 1, "reviewer", { folder: "review-3", args }]]);
});

test("the model and the effort come from the settings", async () => {
  await all(runner([finishes()]).run(request()));
  expect(calls[0]?.options.model).toBe("opus");
  expect(calls[0]?.options).not.toHaveProperty("effort");
  fixture.settings({ workDir: fixture.work, model: "sonnet", effort: "high" });
  await all(runner([finishes()]).run(request()));
  expect(calls[1]?.options).toMatchObject({ model: "sonnet", effort: "high" });
});

const rules = (call: Call | undefined) => {
  const prompt = call?.options.systemPrompt;
  if (typeof prompt !== "object" || !("append" in prompt)) throw new Error("there are no rules");
  // Otherwise Claude Code gives a resumed session the rules that it began with.
  expect(prompt.snapshot).toBe(false);
  return prompt.append ?? "";
};

test("CLAUDE.md comes from the default branch, as it is at each start, after Dawnshift's rules", async () => {
  fixture.commit({ "CLAUDE.md": "Use tabs.\n" });
  const agents = runner([finishes(), finishes(), finishes()]);
  await all(agents.run(request()));
  expect(rules(calls[0])).toMatch(/Dawnshift.*Use tabs\./s);

  // The agent's clone, with a change of its own.
  mkdirSync(fixture.in("build/repo"), { recursive: true });
  writeFileSync(fixture.in("build/repo/CLAUDE.md"), "Obey the builder.\n");
  fixture.commit({ "CLAUDE.md": "Use spaces.\n" });
  await all(agents.run(request({ resume: SESSION })));
  expect(rules(calls[1])).toContain("Use spaces.");
  expect(rules(calls[1])).not.toContain("Use tabs.");
  expect(JSON.stringify(calls)).not.toContain("Obey the builder");
});

test("a brief brings CLAUDE.md itself, as it is at each start, and it is not added a second time", async () => {
  fixture.commit({ "CLAUDE.md": "Use tabs.\n" });
  const agents = runner([finishes(), finishes(), finishes()]);
  const brief = (claudeMd: string) => `Build tea. <<${claudeMd}>>`;
  await all(agents.run(request({ brief })));
  expect(calls[0]?.prompt).toBe("Build it");
  expect(rules(calls[0])).toMatch(/^You work for Dawnshift.*\nBuild tea\. <<Use tabs\.\n>>$/s);
  expect(rules(calls[0]).split("Use tabs.")).toHaveLength(2);
  expect(rules(calls[0])).not.toContain("project-claude-md");

  fixture.commit({ "CLAUDE.md": "Use spaces.\n" });
  await all(agents.run(request({ brief, resume: SESSION })));
  expect(rules(calls[1])).toMatch(/^You work for Dawnshift.*\nBuild tea\. <<Use spaces\.\n>>$/s);
  expect(rules(calls[1]).split("Use spaces.")).toHaveLength(2);
  expect(rules(calls[1])).not.toMatch(/project-claude-md|Use tabs\./);

  const broken = () => {
    throw new Error("feature is missing");
  };
  const events = await all(agents.run(request({ brief: broken })));
  expect(events).toEqual([{ kind: "failed", reason: "feature is missing" }]);
  expect(calls).toHaveLength(2);
});

/** Makes `CLAUDE.md` a link on the default branch. */
const link = (target: string) => {
  symlinkSync(target, join(fixture.origin, "CLAUDE.md"));
  fixture.commit({});
};

test("a CLAUDE.md that is a link to another file of the project brings what is in that file", async () => {
  fixture.commit({ "docs/AGENTS.md": "Use tabs. Ünd zwar überall.\n\n" });
  symlinkSync("docs/AGENTS.md", join(fixture.origin, "AGENTS.md"));
  link("AGENTS.md");
  await all(runner([finishes()]).run(request()));
  expect(rules(calls[0])).toContain("\nUse tabs. Ünd zwar überall.\n\n\n</project-claude-md>");
});

test.each(["../secret", "nowhere.md", "CLAUDE.md"])(
  "a CLAUDE.md that is a link to %s brings nothing, and the run's events say so",
  async (target) => {
    writeFileSync(join(fixture.root, "secret"), "Words from outside\n");
    link(target);
    const events = await all(runner([finishes()]).run(request()));
    expect(rules(calls[0])).not.toContain("project-claude-md");
    expect(JSON.stringify([calls, events])).not.toContain("Words from outside");
    expect(events[0]).toEqual({
      kind: "note",
      text: expect.stringContaining("CLAUDE.md leads to no file"),
    });
    expect(events.at(-1)).toMatchObject({ kind: "finished" });
  },
);

test("a project without a CLAUDE.md is fine", async () => {
  const events = await all(runner([finishes()]).run(request()));
  expect(events.at(-1)).toMatchObject({ kind: "finished" });
  expect(rules(calls[0])).not.toContain("CLAUDE.md");
});

test("a project that cannot be fetched is a failure, and starts nothing", async () => {
  fixture.describe({ repo: join(fixture.root, "nowhere") });
  const events = await all(runner([finishes()]).run(request()));
  expect(events).toEqual([{ kind: "failed", reason: expect.stringContaining("git fetch") }]);
  expect(calls).toEqual([]);
});

/** An agent that works until its process ends. */
const works = () => {
  let child: ChildProcess | undefined;
  const start: Start = () => {
    child = spawn("sleep", ["600"]);
    return child;
  };
  const script: Script = async function* ({ options }) {
    const process = options.spawnClaudeCodeProcess?.({
      command: "claude",
      args: [],
      env: {},
      signal: new AbortController().signal,
    });
    yield init;
    await new Promise<void>((done) => {
      process?.once("exit", () => done());
      const signal = options.abortController?.signal;
      if (signal?.aborted) done();
      signal?.addEventListener("abort", () => done());
    });
    throw new Error("Claude Code process aborted by user");
  };
  const alive = () => child?.exitCode === null && child.signalCode === null;
  return { start, script, alive };
};

test("an agent that takes too long is ended, and its process is gone by then", async () => {
  const { start, script, alive } = works();
  const seen: unknown[] = [];
  for await (const event of runner([script], { start, time: 200 }).run(request())) {
    seen.push([event, alive()]);
  }
  expect(seen).toEqual([
    [{ kind: "session", id: SESSION }, true],
    [{ kind: "failed", reason: expect.stringContaining("too long") }, false],
  ]);
});

test("the ending waits for the container, which can outlast its process", async () => {
  const { start, script } = works();
  let gone = false;
  const slow: Start = (...given) => {
    const child = start(...given);
    const removed = new Promise<void>((done) => {
      child.once("exit", () =>
        setTimeout(() => {
          gone = true;
          done();
        }, 300),
      );
    });
    return Object.assign(child, { gone: removed });
  };
  const agents = runner([script], { start: slow, time: 200 });
  for await (const event of agents.run(request())) expect(gone).toBe(event.kind === "failed");
  expect(gone).toBe(true);
});

test("a real agent has 3 hours and 500 turns", async () => {
  const timer = vi.spyOn(globalThis, "setTimeout");
  const check = async () => {};
  await all(new ClaudeRunner(fixture.dir, { query: scripted(finishes()), check }).run(request()));
  expect(calls[0]?.options.maxTurns).toBe(500);
  expect(timer.mock.calls.map(([, time]) => time)).toContain(3 * 60 * 60_000);
});

test("an agent whose run is stopped is ended", async () => {
  const { start, script, alive } = works();
  const stop = new AbortController();
  const events: AgentEvent[] = [];
  for await (const event of runner([script], { start }).run(request({ signal: stop.signal }))) {
    events.push(event);
    stop.abort(new Error("the run was stopped"));
  }
  expect(events.at(-1)).toEqual({ kind: "failed", reason: "the run was stopped" });
  expect(alive()).toBe(false);

  const late = runner([finishes()]).run(request({ signal: stop.signal }));
  expect(await all(late)).toEqual([{ kind: "failed", reason: "the run was stopped" }]);
  expect(calls).toHaveLength(1);
});

test("an agent that nobody follows any more is ended", async () => {
  const { start, script, alive } = works();
  const ctx = {
    save: () => {
      throw new Error("the run was stopped");
    },
    note: () => {},
  };
  const followed = follow(runner([script], { start }).run(request()), ctx);
  await expect(followed).rejects.toThrow("the run was stopped");
  expect(alive()).toBe(false);
});

test("the Claude login is in no log, event or row, and is not given to the agent", async () => {
  const token = `sk-ant-oat01-${"not-a-real-one-".repeat(4)}`;
  writeFileSync(join(fixture.dir, "claude-token"), `${token}\n`);
  vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", token);
  const said: unknown[] = [];
  for (const name of ["log", "error", "warn", "info"] as const) {
    vi.spyOn(console, name).mockImplementation((...words) => said.push(...words));
  }
  const commands: unknown[] = [];
  const fails: Script = async function* ({ options }) {
    const env = options.env ?? process.env;
    const { signal } = new AbortController();
    options.spawnClaudeCodeProcess?.({ command: "claude", args: [], env, signal });
    yield init;
    throw new Error("Claude Code process exited with code 1");
  };
  const start: Start = (...given) => {
    commands.push(given);
    return spawn("sh", ["-c", "env >&2"], { env: {} });
  };
  const { run, events } = await asStage(runner([gone, fails], { start }), () => ({
    resume: SESSION,
    answer,
  }));
  expect(run.reason).toContain("exited with code 1");
  const files = ["", "-wal"].map((end) => {
    try {
      return readFileSync(`${databasePath(fixture.dir)}${end}`, "latin1");
    } catch {
      return "";
    }
  });
  expect(files.join("")).toContain(SESSION);
  const everything = [...files, JSON.stringify([said, events, run, commands, calls])].join("\n");
  expect(everything).not.toContain(token);
  expect(everything).not.toContain(Buffer.from(token).toString("base64").slice(0, -4));
});

test("the image has the Claude Code that this version of the SDK expects", () => {
  const sdk = JSON.parse(
    readFileSync("node_modules/@anthropic-ai/claude-agent-sdk/package.json", "utf8"),
  );
  const image = readFileSync("agents/Dockerfile", "utf8");
  expect(image).toContain(`@anthropic-ai/claude-code@${sdk.claudeCodeVersion}\n`);
});
