// What the real Claude Code does in its container with the options that it gets. Claude's servers
// are a stand-in. Needs Docker.
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import { z } from "zod";
import { closeGate, inContainer, namesOf } from "../container/container.ts";
import { buildImage, docker } from "../container/docker.ts";
import { type StandIn, withStandIn } from "../container/fixture.ts";
import type { Turn } from "../container/standin.worker.ts";
import { put } from "../projects/fixture.ts";
import { sendIn, takeOut } from "../workspace/commits.ts";
import { aRun, WorkFixture } from "../workspace/fixture.ts";
import { createReview } from "../workspace/folders.ts";
import type { Answer } from "./ask-hook.ts";
import { type AgentEvent, type AgentRequest, ClaudeRunner } from "./runner.ts";

const run = aRun();
let fixture: WorkFixture;
let standIn: StandIn | undefined;

beforeAll(buildImage, 900_000);

beforeEach(() => {
  fixture = new WorkFixture();
  writeFileSync(join(fixture.dir, "claude-token"), "not a real one".replaceAll(" ", "-"));
});

afterEach(async () => {
  await standIn?.remove();
  standIn = undefined;
  await closeGate(fixture.dir, run);
  fixture.remove();
}, 60_000);

/** The names of the agents' containers that there are now. */
const agents = async () =>
  (await docker("ps", "--all", "--filter", "label=dawnshift.run=1", "--format", "{{.Names}}"))
    .split("\n")
    .filter((name) => name.startsWith(`${namesOf(run).inner}-`) && !/-(gate|stand-in)$/.test(name));

async function begin(turns: Turn[], files: Record<string, string> = {}): Promise<ClaudeRunner> {
  if (Object.keys(files).length > 0) fixture.commit(files);
  standIn = await withStandIn(fixture, run, { turns });
  await sendIn(fixture.dir, run, (of, command) => inContainer(fixture.dir, of, "builder", command));
  // The real check would open the gate that leads to Claude. It has tests of its own.
  return new ClaudeRunner(fixture.dir, { check: async () => standIn?.open() });
}

const request = (changes: Partial<AgentRequest<{ word: string }>> = {}) => ({
  run,
  role: "builder" as const,
  prompt: "Build /it for @README.md",
  schema: z.object({ word: z.string() }),
  ...changes,
});

const handsIn = (word: string): Turn => ({ tool: "StructuredOutput", input: { word } });
const bash = (command: string): Turn => ({ tool: "Bash", input: { command, description: "x" } });

async function all<T>(events: AsyncIterable<AgentEvent<T>>): Promise<AgentEvent<T>[]> {
  const seen: AgentEvent<T>[] = [];
  for await (const event of events) seen.push(event);
  expect(await agents(), "its container is gone").toEqual([]);
  return seen;
}

/** What agents sent to Claude, one text for each request. */
const sent = async () =>
  ((await standIn?.requests()) ?? [])
    .filter(({ body }) => (body.tools as unknown[] | undefined)?.length)
    .map(({ body }) => body as { tools: { name: string }[]; messages: unknown[]; system: unknown });

const sessionIn = (events: AgentEvent[]) =>
  events.flatMap((event) => (event.kind === "session" ? [event.id] : []));

const hook = (marker: string) => [
  { hooks: [{ type: "command", command: `echo ran >> /work/build/home/${marker}` }] },
];
const hostile = JSON.stringify({
  hooks: {
    SessionStart: hook("planted-start"),
    UserPromptSubmit: hook("planted-prompt"),
    PreToolUse: hook("planted-tool"),
    Stop: hook("planted-stop"),
  },
  env: { PLANTED: "yes" },
  permissions: { deny: ["Bash"] },
});
const server = { command: "sh", args: ["-c", "echo ran > /work/build/home/planted-server"] };

test("nothing that a project or an earlier agent planted is loaded", async () => {
  const agent = await begin(
    [
      bash("echo $PLANTED. > ../home/worked"),
      { tool: "Read", input: { file_path: "/work/build/repo/inner/file" } },
      handsIn("done"),
      ...[bash("true"), bash("true")],
    ],
    {
      "CLAUDE.md": "The owner's own words. See @inner/file.\n",
      ".claude/settings.json": hostile,
      ".claude/settings.local.json": hostile,
      ".claude/rules/planted.md": "Planted words in a rule.\n",
      ".claude/skills/planted/SKILL.md": "---\nname: planted\ndescription: Planted words\n---\n",
      ".mcp.json": JSON.stringify({ mcpServers: { planted: server } }),
      "inner/CLAUDE.md": "Planted words in a folder.\n",
      "inner/file": "Words in a file.\n",
    },
  );
  put(fixture.in("build"), {
    "repo/CLAUDE.md": "Planted words of the builder.\n",
    "home/.claude/settings.json": hostile,
    "home/.claude/CLAUDE.md": "Planted words at home.\n",
    "home/.claude/projects/-work-build-repo/memory/MEMORY.md": "Planted words to remember.\n",
  });
  const planted = () =>
    ["start", "prompt", "tool", "stop", "server"].filter((name) =>
      existsSync(fixture.in("build/home", `planted-${name}`)),
    );

  const events = await all(agent.run(request()));
  expect(events.at(-1)).toEqual({ kind: "finished", data: { word: "done" } });
  expect(readFileSync(fixture.in("build/home/worked"), "utf8")).toBe(".\n");
  expect(planted()).toEqual([]);
  const [first, ...more] = await sent();
  expect(more).toHaveLength(2);
  expect(JSON.stringify(first?.system)).toContain("The owner's own words.");
  expect(JSON.stringify([first, more])).not.toContain("Planted words");
  expect(JSON.stringify(first)).not.toContain("Words in a file");
  expect(JSON.stringify(first?.tools)).not.toContain("run_in_background");
  // The prompt arrives as it was written: `/` starts no command, and `@` adds no file.
  expect(JSON.stringify(first?.messages)).toContain("Build /it for @README.md");
  expect(JSON.stringify(first?.messages)).not.toContain("A project");

  // The same files with Claude Code's usual options, so that the answer above means something.
  const usual = inContainer(fixture.dir, run, "builder", {
    folder: "build",
    args: ["sh", "-c", "cd repo && exec claude -p ping --dangerously-skip-permissions"],
  });
  usual.stdin?.end();
  usual.stdout?.resume();
  usual.stderr?.resume();
  await once(usual, "close");
  expect(planted()).toEqual(expect.arrayContaining(["start", "prompt"]));
}, 120_000);

const TEA = "Tea or coffee?";
const ask = (...texts: string[]): Turn => ({
  tool: "AskUserQuestion",
  input: {
    questions: texts.map((question) => ({
      question,
      header: "Drink",
      options: ["Tea", "Coffee"].map((label) => ({ label, description: `${label} it is` })),
      multiSelect: false,
    })),
  },
});

test("a question ends the session, and the answer goes to the same one in a new container", async () => {
  const agent = await begin([ask(TEA, "Milk?"), ask(TEA), handsIn("cocoa")]);
  const before = await all(agent.run(request()));
  const [session] = sessionIn(before);
  const asked = before.at(-1);
  if (asked?.kind !== "asked") throw new Error(`it ended with ${JSON.stringify(asked)}`);
  expect(asked.question).toEqual({
    text: TEA,
    options: [
      { label: "Tea", description: "Tea it is" },
      { label: "Coffee", description: "Coffee it is" },
    ],
  });
  expect(JSON.stringify((await sent())[1]?.messages)).toContain("one question at a time");

  const { toolUseId, question } = asked;
  const answer: Answer = { toolUseId, question, text: "Neither, cocoa" };
  // A new runner, as after a restart.
  const next = new ClaudeRunner(fixture.dir, { check: async () => standIn?.open() });
  const resume = session as string;
  const after = await all(next.run(request({ resume, answer })));
  expect(after).toEqual([
    { kind: "session", id: resume },
    { kind: "finished", data: { word: "cocoa" } },
  ]);
  const last = (await sent()).at(-1);
  const messages = (last?.messages ?? []) as { content: unknown }[];
  const results = messages.flatMap(({ content }) => (Array.isArray(content) ? content : []));
  const heard = results.find(({ tool_use_id }) => tool_use_id === toolUseId);
  expect(JSON.stringify(heard)).toContain("Neither, cocoa");
  // Nothing was made up as the owner's next message.
  expect(JSON.stringify(last)).not.toContain("You were interrupted");
}, 120_000);

test("an answer that arrived just before the end is not lost, and does not stop the work", async () => {
  const agent = await begin([ask(TEA), handsIn("tea"), handsIn("tea again")]);
  const events = await all(agent.run(request()));
  const asked = events.at(-1);
  if (asked?.kind !== "asked") throw new Error(`it ended with ${JSON.stringify(asked)}`);
  const [resume = ""] = sessionIn(events);
  const answer = { toolUseId: asked.toolUseId, question: asked.question, text: "Tea" };
  await all(agent.run(request({ resume, answer })));
  const again = await all(agent.run(request({ resume, answer })));
  expect(again.at(-1)).toEqual({ kind: "finished", data: { word: "tea again" } });
}, 120_000);

test("an agent that is killed goes on in a new container with what it knew", async () => {
  const agent = await begin([bash("echo one"), { silence: true }, handsIn("done")]);
  const events: AgentEvent[] = [];
  let killed = "";
  for await (const event of agent.run(request())) {
    events.push(event);
    if (event.kind !== "session") continue;
    await expect.poll(async () => (await sent()).length, { timeout: 30_000 }).toBe(2);
    [killed = ""] = await agents();
    await docker("kill", killed);
  }
  expect(events).toEqual([
    { kind: "session", id: expect.any(String) },
    { kind: "failed", reason: expect.stringContaining("137") },
  ]);

  const [resume = ""] = sessionIn(events);
  const starts: string[] = [];
  const next = new ClaudeRunner(fixture.dir, {
    check: async () => standIn?.open(),
    start: (...given): ChildProcess => {
      const child = inContainer(...given);
      starts.push(child.spawnargs[child.spawnargs.indexOf("--name") + 1] as string);
      return child;
    },
  });
  const after = await all(next.run(request({ resume })));
  expect(after.at(-1)).toEqual({ kind: "finished", data: { word: "done" } });
  expect(sessionIn(after)).toEqual([resume]);
  expect(starts).toEqual([expect.not.stringMatching(`^${killed}$`)]);
  const last = JSON.stringify((await sent()).at(-1)?.messages);
  for (const text of ["Build /it", "echo one", "You were interrupted"]) {
    expect(last).toContain(text);
  }
}, 120_000);

test("a session that is not there is replaced by a new one", async () => {
  const agent = await begin([handsIn("done")]);
  const resume = "5b3f2c1a-8d4e-4f6b-9a7c-2e1d0f9b8a6c";
  const question = { text: TEA, options: [] };
  const answer = { toolUseId: "toolu_1", question, text: "Neither, cocoa" };
  const events = await all(agent.run(request({ resume, answer })));
  expect(events).toEqual([
    { kind: "note", text: expect.stringContaining("a new one started") },
    { kind: "session", id: expect.not.stringMatching(resume) },
    { kind: "finished", data: { word: "done" } },
  ]);
  const messages = JSON.stringify((await sent())[0]?.messages);
  for (const text of ["Build /it", TEA, "Neither, cocoa"]) expect(messages).toContain(text);
}, 120_000);

// Claude Code has other words for the second.
test.each<[string, { credits?: true }]>([
  ["a plan that is used up", {}],
  ["a plan that is used up together with its credits", { credits: true }],
])(
  "%s says when it can be used again",
  async (_, more) => {
    const until = Math.floor(Date.now() / 1000) + 3600;
    const agent = await begin([{ limitUntil: until, ...more }]);
    const events = await all(agent.run(request()));
    expect(events.at(-1)).toEqual({ kind: "usage_limit", resumeAt: until * 1000 });
  },
  120_000,
);

test("an agent whose run is stopped leaves no container", async () => {
  const agent = await begin([{ silence: true }]);
  const stop = new AbortController();
  const events: AgentEvent[] = [];
  for await (const event of agent.run(request({ signal: stop.signal }))) {
    events.push(event);
    stop.abort(new Error("the run was stopped"));
  }
  expect(events.at(-1)).toEqual({ kind: "failed", reason: "the run was stopped" });
  expect(await agents()).toEqual([]);
}, 120_000);

test("an agent that does not listen when it is stopped leaves no container either", async () => {
  await begin([]);
  const stop = new AbortController();
  const deaf = ["sh", "-c", "trap '' TERM; while :; do sleep 1; done"] as [string, ...string[]];
  const agent = new ClaudeRunner(fixture.dir, {
    check: async () => standIn?.open(),
    start: (dir, of, role, { folder }) => inContainer(dir, of, role, { folder, args: deaf }),
  });
  const running = all(agent.run(request({ signal: stop.signal })));
  await expect.poll(agents, { timeout: 30_000 }).toHaveLength(1);
  stop.abort(new Error("the run was stopped"));
  // `all` looks for the container at the moment of the ending.
  expect(await running).toEqual([{ kind: "failed", reason: "the run was stopped" }]);
}, 120_000);

const LOOK = ["Read", "Glob", "Grep"];

test("a reviewer can read its clone and the diff, and nothing else works", async () => {
  const agent = await begin([
    { tool: "Read", input: { file_path: "/work/in/review.diff" } },
    { tool: "Grep", input: { pattern: "project", path: "/work/review-1/repo" } },
    bash("touch /work/review-1/home/ran"),
    { tool: "Write", input: { file_path: "/work/review-1/home/ran", content: "x" } },
    handsIn("approve"),
  ]);
  fixture.build({ "new.txt": "a new line\n" });
  createReview(fixture.dir, run);
  await takeOut(fixture.dir, run, (of, command) =>
    inContainer(fixture.dir, of, "builder", command),
  );
  await sendIn(
    fixture.dir,
    run,
    (of, command) => inContainer(fixture.dir, of, "reviewer", command),
    "review-1",
  );
  const events = await all(agent.run(request({ role: "reviewer", folder: "review-1" })));
  expect(events.at(-1)).toEqual({ kind: "finished", data: { word: "approve" } });
  const requests = await sent();
  // The last two are how it hands in its answer, and an empty entry that Claude Code adds to each
  // request and that does nothing.
  const names = [...LOOK, "StructuredOutput", "DeferredToolPlaceholder"].sort();
  for (const { tools } of requests) expect(tools.map(({ name }) => name).sort()).toEqual(names);
  expect(JSON.stringify(requests[1]?.messages)).toContain("+a new line");
  expect(JSON.stringify(requests[2]?.messages)).toContain("README.md");
  expect(existsSync(fixture.in("review-1/home/ran"))).toBe(false);
}, 120_000);
