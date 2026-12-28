import { expect, test } from "vitest";
import { z } from "zod";
import { aRun } from "../workspace/fixture.ts";
import { FakeRunner } from "./fake.ts";
import { type AgentRequest, follow } from "./runner.ts";

const request: AgentRequest<{ word: string }> = {
  run: aRun(),
  role: "builder",
  prompt: "Build it",
  schema: z.object({ word: z.string() }),
};

const followed = async (agents: FakeRunner) => {
  const saved: unknown[] = [];
  const ending = await follow(agents.run(request), {
    save: (changes) => saved.push(changes),
    note: (text, detail) => saved.push([text, detail]),
  });
  return { ending, saved };
};

test("plays its scripts in order, and remembers what it was asked to do", async () => {
  const agents = new FakeRunner(
    [
      { kind: "session", id: "one" },
      { kind: "note", text: "It began", detail: "again" },
      { kind: "failed", reason: "no luck" },
    ],
    async ({ prompt }) => [{ kind: "finished", data: { word: prompt } }],
  );
  expect(await followed(agents)).toEqual({
    ending: { kind: "failed", reason: "no luck" },
    saved: [{ session_id: "one" }, ["It began", "again"]],
  });
  const finished = { kind: "finished", data: { word: "Build it" } };
  expect(await followed(agents)).toEqual({ ending: finished, saved: [] });
  expect(agents.requests).toEqual([request, request]);
});

test.each<[string, FakeRunner, string]>([
  ["no script is left", new FakeRunner(), "no script"],
  ["a script is empty", new FakeRunner([]), "has to end"],
  ["a script does not end", new FakeRunner([{ kind: "session", id: "one" }]), "has to end"],
  [
    "a script goes on after its end",
    new FakeRunner([
      { kind: "failed", reason: "x" },
      { kind: "note", text: "more" },
    ]),
    "has to end",
  ],
  [
    "it hands in something else than was asked for",
    new FakeRunner([{ kind: "finished", data: { word: 1 } }]),
    "word",
  ],
])("throws when %s, which a real agent does not do", async (_, agents, reason) => {
  await expect(followed(agents)).rejects.toThrow(reason);
});
