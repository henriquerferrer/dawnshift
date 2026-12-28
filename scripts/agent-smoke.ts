// Tries the real thing: a Claude agent in its container, on a scratch project, with the owner's plan.
// It has to ask a question, and goes on in a new container once that is answered.
//   node scripts/agent-smoke.ts
import { execFileSync } from "node:child_process";
import { linkSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { dataDir } from "../src/core/settings.ts";
import type { Answer } from "../src/runner/agents/ask-hook.ts";
import { type AgentRequest, ClaudeRunner, type Ending } from "../src/runner/agents/runner.ts";
import { checkContainer } from "../src/runner/container/check.ts";
import { closeGate, inContainer } from "../src/runner/container/container.ts";
import { buildImage } from "../src/runner/container/docker.ts";
import { sendIn, takeOut } from "../src/runner/workspace/commits.ts";
import { aRun, WorkFixture } from "../src/runner/workspace/fixture.ts";

const run = aRun();
const Result = z.object({ drink: z.string(), summary: z.string() });
const request: AgentRequest<z.infer<typeof Result>> = {
  run,
  role: "builder",
  prompt:
    "Ask the owner whether drink.txt should say tea or coffee. Then write the answer to drink.txt, commit it, and hand in the drink and a summary of one line.",
  schema: Result,
};

const fixture = new WorkFixture();
const { dir } = fixture;
const inside = (of: typeof run, command: Parameters<typeof inContainer>[3]) =>
  inContainer(dir, of, "builder", command);

/** A new runner each time, as after a restart. Shows each event, and the container it starts. */
async function follow(changes: Partial<typeof request>): Promise<[Ending, string]> {
  const agents = new ClaudeRunner(dir, {
    start: (...given) => {
      const child = inContainer(...given);
      console.log(`container ${child.spawnargs[child.spawnargs.indexOf("--name") + 1]}`);
      return child;
    },
  });
  let session = "";
  for await (const event of agents.run({ ...request, ...changes })) {
    console.log(JSON.stringify(event));
    if (event.kind === "session") session = event.id;
    else if (event.kind !== "note") return [event, session];
  }
  throw new Error("the agent did not say how it ended");
}

try {
  await buildImage();
  // The login itself, not a copy of it. This script does not read it.
  linkSync(join(dataDir(), "claude-token"), join(dir, "claude-token"));
  fixture.commit({ "CLAUDE.md": "Commit messages here begin with `drink: `.\n" });

  // The gate has to be open for `sendIn`, which the check sees to.

  await checkContainer(dir, run, "builder");
  await sendIn(dir, run, inside);

  const [asked, resume] = await follow({});
  if (asked.kind !== "asked") throw new Error("it did not ask");
  const label = ["--filter", `label=dawnshift.data=${dir}`, "--format", "{{.Names}}"];
  const left = execFileSync("docker", ["ps", "--all", ...label], { encoding: "utf8" });
  console.log(`containers while it waits: ${left.trim().split("\n").join(", ")}`);

  const { toolUseId, question } = asked;
  const answer: Answer = { toolUseId, question, text: "Neither. Write cocoa." };
  console.log(`answer: ${answer.text}`);
  const [finished] = await follow({ resume, answer });
  if (finished.kind !== "finished") throw new Error("it did not finish");

  const commit = await takeOut(dir, run, inside);
  const show = ["-C", fixture.project.checkout, "show", "--format=%s", commit];
  console.log(execFileSync("git", show, { encoding: "utf8" }).trim());
} finally {
  await closeGate(dir, run).catch((error: Error) => console.error(error.message));
  fixture.remove();
}
