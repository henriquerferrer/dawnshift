import { queryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { readAnswer, settleCommand } from "../../core/commands.ts";
import { type CommandAnswer, RunId } from "../../core/contract.ts";
import { appDb } from "../db.server.ts";

/** What the runner made of a command. `run` is the run it was about, if the result names one. */
export type Answer = { ok: true; run: number | null } | Extract<CommandAnswer, { ok: false }>;

const forPage = (answer: CommandAnswer): Answer =>
  answer.ok ? { ok: true, run: RunId.safeParse(answer.result).data?.id ?? null } : answer;

/** Null while there is no answer. */
const getAnswer = createServerFn({ method: "GET" })
  .validator(z.int())
  .handler(({ data: id }) => {
    const answer = readAnswer(appDb(), id);
    return answer ? forPage(answer) : null;
  });

export const answerQuery = (id: number) =>
  queryOptions({ queryKey: ["command", id], queryFn: () => getAnswer({ data: id }) });

/** Takes a command back, or gives its answer. Null when the runner is at work on it. */
export const settle = createServerFn({ method: "POST" })
  .validator(z.int())
  .handler(({ data: id }): "withdrawn" | Answer | null => {
    const end = settleCommand(appDb(), id);
    if (end === undefined || end === "withdrawn") return end ?? null;
    return forPage(end);
  });
