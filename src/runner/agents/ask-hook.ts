// How an agent asks the owner something: the call of the tool is put off, which ends the session's
// turn, and it is answered when the session goes on.
import type { HookCallback } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";

export type Question = { text: string; options: { label: string; description: string }[] };

/** `text` is the label of an option, or the owner's own words. */
export type Answer = { toolUseId: string; question: Question; text: string };

/** The tool that agents ask with. */
export const ASK = "AskUserQuestion";

/** What the tool is called with: one question, with one choice. */
const Asked = z.object({
  questions: z.tuple([
    z.object({
      question: z.string(),
      options: z.array(z.object({ label: z.string(), description: z.string() })),
      multiSelect: z.literal(false).optional(),
    }),
  ]),
});

export const ONE_AT_A_TIME =
  "The owner answers one question at a time, with one choice. Ask the most important question by itself, with multiSelect false.";

/** The question in a call of the tool. Undefined when it holds more than one, or several choices. */
export function questionIn(input: unknown): Question | undefined {
  const { data } = Asked.safeParse(input);
  if (!data) return undefined;
  const [{ question, options }] = data.questions;
  return { text: question, options };
}

/**
 * Decides about each call of the tool. The one that `answer` is for goes through with it, and any
 * other is put off. `answered` tells whether that call came.
 */
export function askHook(answer?: Answer): { hook: HookCallback; answered: () => boolean } {
  let came = false;
  const hook: HookCallback = async (call) => {
    // A call that is not understood is refused too: nobody could be shown it.
    const input = call.hook_event_name === "PreToolUse" ? call.tool_input : undefined;
    const question = questionIn(input);
    if (!question) return decision({ permissionDecision: "deny", reason: ONE_AT_A_TIME });
    if (call.hook_event_name !== "PreToolUse" || call.tool_use_id !== answer?.toolUseId) {
      return decision({ permissionDecision: "defer" });
    }
    came = true;
    const answers = { [question.text]: answer.text };
    return decision({
      permissionDecision: "allow",
      updatedInput: { ...(input as object), answers },
    });
  };
  return { hook, answered: () => came };
}

function decision({
  reason,
  ...rest
}: {
  permissionDecision: "allow" | "deny" | "defer";
  reason?: string;
  updatedInput?: Record<string, unknown>;
}) {
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse" as const,
      ...rest,
      ...(reason && { permissionDecisionReason: reason }),
    },
  };
}
