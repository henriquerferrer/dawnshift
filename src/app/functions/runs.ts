import { queryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { clock } from "../../core/clock.ts";
import { sendCommand } from "../../core/commands.ts";
import { RunId } from "../../core/contract.ts";
import { pullRequestsOf } from "../../core/pull-request.ts";
import { type Run, type RunEvent, readRun, runToShow } from "../../core/runs.ts";
import { dataDir } from "../../core/settings.ts";
import { appDb } from "../db.server.ts";

/** What the Run screen shows. */
export type RunView = {
  /** The time of this reading, by the clock that the other times are from. */
  now: number;
  run: Pick<
    Run,
    | "id"
    | "project_id"
    | "feature_id"
    | "feature_title"
    | "stage"
    | "status"
    | "pr_number"
    | "resume_at"
    | "reason"
    | "started_at"
    | "ended_at"
  >;
  /** Oldest first. */
  events: RunEvent[];
  /** The address that the number of a pull request goes behind, or null when there is none. */
  pullRequests: string | null;
};

/** Null when there is no such run. */
export const getRun = createServerFn({ method: "GET" })
  .validator(z.int())
  .handler(({ data }): RunView | null => {
    const found = readRun(appDb(), data);
    if (!found) return null;
    const { id, project_id, feature_id, feature_title, stage, status } = found.run;
    const { pr_number, resume_at, reason, started_at, ended_at } = found.run;
    return {
      now: clock.now(),
      run: {
        ...{ id, project_id, feature_id, feature_title, stage, status },
        ...{ pr_number, resume_at, reason, started_at, ended_at },
      },
      events: found.events,
      pullRequests: pullRequestsOf(dataDir(), project_id),
    };
  });

export const runQuery = (id: number) =>
  queryOptions({ queryKey: ["run", id], queryFn: () => getRun({ data: id }) });

/** The id of the run that `/runs` leads to. Null when there was none yet. */
export const getRunToShow = createServerFn({ method: "GET" }).handler(
  () => runToShow(appDb()) ?? null,
);

export const runToShowQuery = queryOptions({
  queryKey: ["run", "to show"],
  queryFn: () => getRunToShow(),
});

/** Asks the runner to stop a run. Returns the command's id. */
export const stopRun = createServerFn({ method: "POST" })
  .validator(RunId)
  .handler(({ data }) => sendCommand(appDb(), "stop", data));

/** Asks the runner to try again what a run is stuck on. Returns the command's id. */
export const retryRun = createServerFn({ method: "POST" })
  .validator(RunId)
  .handler(({ data }) => sendCommand(appDb(), "retry", data));
