import { queryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { runnerAlive } from "../../core/runner-status.ts";
import { appDb } from "../db.server.ts";

const getRunner = createServerFn({ method: "GET" }).handler(() => ({
  alive: runnerAlive(appDb()),
}));

export const runnerQuery = queryOptions({ queryKey: ["runner"], queryFn: () => getRunner() });
