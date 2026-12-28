import { queryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { readRun } from "../../core/runs.ts";
import { appDb } from "../db.server.ts";

/** A run and its events, oldest first. Null when there is no such run. */
export const getRun = createServerFn({ method: "GET" })
  .validator(z.int())
  .handler(({ data: id }) => readRun(appDb(), id) ?? null);

export const runQuery = (id: number) =>
  queryOptions({ queryKey: ["run", id], queryFn: () => getRun({ data: id }) });
