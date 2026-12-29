import { type Db, modeOf, openDb } from "../core/db/open.ts";
import { createDataDir, databasePath } from "../core/settings.ts";

let db: Db | undefined;

/** The app's one connection to the database, in the mode that this has. */
export function appDb(): Db {
  db ??= openDb(databasePath(createDataDir()), "any");
  return db;
}

/** Whether this is a demo, in which everything is made up. The mode of its database says so. */
export function isDemo(): boolean {
  return modeOf(appDb()) === "demo";
}
