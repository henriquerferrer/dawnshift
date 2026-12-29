import { signal } from "./changes.ts";
import { clock } from "./clock.ts";
import { Feature } from "./contract.ts";
import { type Db, write } from "./db/open.ts";
import { mergedAfter } from "./runs.ts";

export type SavedFeatures = {
  /** The last list that could be read, or null when none ever was. */
  features: Feature[] | null;
  /** When the read of that list began. */
  readAt: number | null;
  /** Why the latest try to read it failed, or null when it did not. */
  reason: string | null;
};

type Row = { list: string | null; read_at: number | null; reason: string | null };

const select = (db: Db, projectId: string) =>
  db
    .prepare<[string], Row>("SELECT list, read_at, reason FROM features WHERE project_id = ?")
    .get(projectId);

/** Undefined for a project that the runner has not tried to read yet. */
export function readFeatures(db: Db, projectId: string): SavedFeatures | undefined {
  const row = select(db, projectId);
  return (
    row && {
      features: row.list === null ? null : Feature.array().parse(JSON.parse(row.list)),
      readAt: row.read_at,
      reason: row.reason,
    }
  );
}

/**
 * For the runner: saves the list, or why it could not be read, which leaves the last list as it was.
 * `readAt` is when the read began, because the list may miss what came later.
 */
export function saveFeatures(
  db: Db,
  projectId: string,
  result: { features: Feature[]; readAt?: number } | { reason: string },
): void {
  write(db, () => {
    const before = select(db, projectId);
    const after: Row =
      "features" in result
        ? {
            list: JSON.stringify(result.features),
            read_at: result.readAt ?? clock.now(),
            reason: null,
          }
        : { list: before?.list ?? null, read_at: before?.read_at ?? null, reason: result.reason };
    db.prepare(
      `INSERT INTO features (project_id, list, read_at, reason) VALUES (?, ?, ?, ?)
       ON CONFLICT (project_id) DO UPDATE
       SET list = excluded.list, read_at = excluded.read_at, reason = excluded.reason`,
    ).run(projectId, after.list, after.read_at, after.reason);
    // What had merged since the last list is left out of that one, and is back with the same list.
    const isBack =
      typeof before?.read_at === "number" &&
      after.read_at !== before.read_at &&
      mergedAfter(db, projectId, before.read_at).length > 0;
    if (after.list !== before?.list || after.reason !== before?.reason || isBack) {
      signal(db, "project", projectId);
    }
  });
}
