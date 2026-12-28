import { queryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { readFeatures } from "../../core/features.ts";
import { appDb } from "../db.server.ts";

/** What the runner last read of a project's features. Null when it has not tried yet. */
export const getProject = createServerFn({ method: "GET" })
  .validator(z.string())
  .handler(({ data: id }) => readFeatures(appDb(), id) ?? null);

export const projectQuery = (id: string) =>
  queryOptions({ queryKey: ["project", id], queryFn: () => getProject({ data: id }) });
