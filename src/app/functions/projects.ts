import { queryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { sendCommand } from "../../core/commands.ts";
import { StartRun } from "../../core/contract.ts";
import { currentProject, readOverview } from "../../core/project.ts";
import { dataDir } from "../../core/settings.ts";
import { appDb } from "../db.server.ts";

/** The id of the project that is set up, or null when none is. */
export const getProjectId = createServerFn({ method: "GET" }).handler(
  () => currentProject(dataDir())?.id ?? null,
);

/** A project's name, features and runs. Null when there is no such project. */
export const getProject = createServerFn({ method: "GET" })
  .validator(z.string())
  .handler(({ data: id }) => {
    const project = currentProject(dataDir());
    return project?.id === id ? { name: project.name, ...readOverview(appDb(), id) } : null;
  });

export const projectQuery = (id: string) =>
  queryOptions({ queryKey: ["project", id], queryFn: () => getProject({ data: id }) });

/** Asks the runner to start a run. Returns the command's id. */
export const startRun = createServerFn({ method: "POST" })
  .validator(StartRun)
  .handler(({ data }) => sendCommand(appDb(), "start", data));

/** Asks the runner to read the project's features again. Returns the command's id. */
export const refreshFeatures = createServerFn({ method: "POST" }).handler(() =>
  sendCommand(appDb(), "refresh"),
);
