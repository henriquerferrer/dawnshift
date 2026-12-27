import { queryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { latestAnswer } from "../../core/commands.ts";
import { runnerAlive } from "../../core/runner-status.ts";
import { appDb } from "../db.server.ts";

const getRunner = createServerFn({ method: "GET" }).handler(() => ({
  alive: runnerAlive(appDb()),
}));

const getLatestAnswer = createServerFn({ method: "GET" }).handler(() => {
  const latest = latestAnswer(appDb());
  if (!latest) return null;
  const { id, kind, answer } = latest;
  return { id, kind, refused: answer.ok ? null : answer.reason };
});

export const runnerQuery = queryOptions({ queryKey: ["runner"], queryFn: () => getRunner() });
export const latestAnswerQuery = queryOptions({
  queryKey: ["command", "latest"],
  queryFn: () => getLatestAnswer(),
});
