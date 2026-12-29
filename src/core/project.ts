import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { clock } from "./clock.ts";
import type { Db } from "./db/open.ts";
import { readFeatures } from "./features.ts";
import { mergedAfter, openRun, type RunSummary, readRuns } from "./runs.ts";

/** What the app needs of a project. The runner reads the rest of the entry. */
export const ProjectName = z.object({
  /** Names the project in addresses and folders. */
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  name: z.string().min(1),
});
export type ProjectName = z.infer<typeof ProjectName>;

/** The file that describes the project, in the data folder `dir`. */
export function projectsPath(dir: string): string {
  return join(dir, "projects.json");
}

/** The project that the runner works on. Undefined when none is set up. */
export function currentProject(dir: string): ProjectName | undefined {
  const path = projectsPath(dir);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    return z.tuple([ProjectName]).parse(JSON.parse(text))[0];
  } catch (error) {
    throw new Error(`cannot use ${path}: ${(error as Error).message}`, { cause: error });
  }
}

/** What the Project screen shows. */
export type Overview = {
  /** The time of this reading, by the clock that `readAt` is from. */
  now: number;
  /** The last list that could be read. Null when none ever was. */
  list: {
    /** `text` is the item file without its header. */
    ready: { id: string; title: string; text: string }[];
    notReady: { id: string; title: string; reason: string }[];
    /** The ids of what is done, by the list or because a run has merged it since. */
    done: string[];
  } | null;
  readAt: number | null;
  /** Why the latest try to read the list failed, or null when it did not. */
  reason: string | null;
  /** The project's runs, newest first. */
  runs: RunSummary[];
  /** The run that keeps another from starting. It can be one of another project. */
  openRun: Pick<RunSummary, "id" | "feature_id" | "feature_title"> | null;
};

export function readOverview(db: Db, projectId: string): Overview {
  // One transaction, so that the lists and the runs are from the same moment.
  return db.transaction(() => {
    const { features = null, readAt = null, reason = null } = readFeatures(db, projectId) ?? {};
    const open = openRun(db);
    // The runner reads the features again after a merge. Until then the list has it as ready still.
    const merged = readAt === null ? [] : mergedAfter(db, projectId, readAt);
    return {
      now: clock.now(),
      list: features && {
        ready: features
          .filter(({ id, group }) => group === "ready" && !merged.includes(id))
          .map(({ id, title, body }) => ({ id, title, text: withoutHeader(body) })),
        notReady: features
          .filter(({ group }) => group === "not_ready")
          .map(({ id, title, reason }) => ({ id, title, reason: reason ?? "" })),
        done: features
          .filter(({ id, group }) => group === "done" || merged.includes(id))
          .map(({ id }) => id),
      },
      readAt,
      reason,
      runs: readRuns(db, projectId),
      openRun: open
        ? { id: open.id, feature_id: open.feature_id, feature_title: open.feature_title }
        : null,
    };
  })();
}

/** A header without an end is left in, because nothing would be left of the file. */
function withoutHeader(body: string): string {
  return body.replace(/^---\r?\n(?:[\s\S]*?\n)?---\r?(?:\n|$)/, "");
}
