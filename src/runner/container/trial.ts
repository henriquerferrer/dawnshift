// What `dawnshift doctor` tries in containers like those of the agents.
import { z } from "zod";
import { claude } from "../../core/settings.ts";
import { isUsageLimit } from "../agents/runner.ts";
import { createReview } from "../workspace/folders.ts";
import { checkContainer, runAgent, withTrial } from "./check.ts";
import { agentArgs, openGate, type Role } from "./container.ts";

/** Runs the check that comes before each agent of that role. Rejects when it finds something. */
export function checkRole(dir: string, role: Role): Promise<void> {
  return withTrial(dir, (run) => {
    const builds = role === "builder" || role === "fixer";
    return checkContainer(dir, run, role, builds ? "build" : createReview(dir, run));
  });
}

/** Which of the programs the image lacks. Nothing of the project is there or runs. */
export function missingTools(dir: string, tools: readonly string[]): Promise<string[]> {
  return withTrial(dir, async (run) => {
    await openGate(dir, run);
    const look = 'for tool; do command -v "$tool" > /dev/null || echo "$tool"; done';
    const args = ["-c", look, "sh", ...tools];
    const started = agentArgs(dir, run, "builder", { folder: "build", args: ["sh", ...args] });
    const { status, out, complaint } = await runAgent(started, 60_000);
    if (status !== 0) throw new Error(complaint || `it ended with ${status}`);
    return out.split("\n").filter(Boolean);
  });
}

/** What Claude Code prints about a question. */
const Said = z.object({ is_error: z.boolean(), result: z.string().default("") });

/**
 * Asks Claude one small question through the gate, with the model that agents use. Rejects with
 * what Claude Code says when that does not work. `used_up`: the login works, and the plan's limit is
 * reached.
 */
export function askClaude(dir: string, open = openGate): Promise<"answered" | "used_up"> {
  return withTrial(dir, async (run) => {
    const folder = createReview(dir, run);
    await open(dir, run);
    const args: [string, ...string[]] = [
      "claude",
      ...["--print", "--output-format", "json", "--no-session-persistence"],
      ...["--model", claude(dir).model, "--tools", "", "--setting-sources", ""],
      ...["--strict-mcp-config", "--system-prompt", "Answer with one word."],
      "Say pong.",
    ];
    const started = agentArgs(dir, run, "reviewer", { folder, args });
    const { status, out, complaint } = await runAgent(started, 2 * 60_000);
    const { data } = Said.safeParse(asJson(out));
    if (!data) throw new Error(complaint || out.trim() || `Claude Code ended with ${status}`);
    if (!data.is_error) return "answered";
    if (isUsageLimit(data.result)) return "used_up";
    throw new Error(data.result || complaint || `Claude Code ended with ${status}`);
  });
}

function asJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
