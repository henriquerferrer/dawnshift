import type { Db } from "../open.ts";

/** Facts about the database itself, such as its mode. */
export function meta(db: Db): void {
  db.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT");
}
