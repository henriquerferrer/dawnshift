import { type Db, openDb } from "../core/db/open.ts";
import { createDataDir, databasePath } from "../core/settings.ts";

let db: Db | undefined;

/** The app's one connection to the database. */
export function appDb(): Db {
  db ??= openDb(databasePath(createDataDir()), "normal");
  return db;
}
