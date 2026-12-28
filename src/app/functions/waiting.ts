import { queryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { AnswerRequest } from "../../core/contract.ts";
import * as questions from "../../core/questions.ts";
import { appDb } from "../db.server.ts";

/** The open questions and the stuck runs. */
export const getWaiting = createServerFn({ method: "GET" }).handler(() =>
  questions.readWaiting(appDb()),
);

export const waitingQuery = queryOptions({ queryKey: ["waiting"], queryFn: () => getWaiting() });

/** Answers a question. The answer is sent 10 seconds later, and can be undone until then. */
export const answerQuestion = createServerFn({ method: "POST" })
  .validator(AnswerRequest)
  .handler(({ data }) => questions.answerQuestion(appDb(), data));

/** Takes an answer back. False when it is too late, or there is nothing to take back. */
export const undoAnswer = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.int() }))
  .handler(({ data }) => questions.undoAnswer(appDb(), data.id));
