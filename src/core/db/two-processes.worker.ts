// One of the two processes of two-processes.test.ts.
import { MIGRATIONS } from "./migrations/index.ts";
import { type Db, openDb, schemaVersion, write } from "./open.ts";

export type Request = { do: "open"; path: string } | { do: "count"; path: string; times: number };
export type Reply = { ok: boolean; schema?: number; mode?: unknown; error?: string };

export function addCounter(db: Db): void {
  db.exec("CREATE TABLE counter (n INTEGER NOT NULL); INSERT INTO counter VALUES (0)");
}

function handle(request: Request): Reply {
  if (request.do === "open") {
    const db = openDb(request.path, "normal");
    const mode = db.prepare("SELECT value FROM meta WHERE key = 'mode'").pluck().get();
    const schema = schemaVersion(db);
    db.close();
    return { ok: true, schema, mode };
  }
  const db = openDb(request.path, "normal", [...MIGRATIONS, addCounter]);
  const read = db.prepare<[], number>("SELECT n FROM counter").pluck();
  const save = db.prepare("UPDATE counter SET n = ?");
  for (let i = 0; i < request.times; i++) write(db, () => save.run((read.get() ?? 0) + 1));
  db.close();
  return { ok: true };
}

if (process.send) {
  process.on("message", (request: Request) => {
    try {
      process.send?.(handle(request));
    } catch (error) {
      process.send?.({ ok: false, error: String(error) } satisfies Reply);
    }
  });
  process.send({ ok: true } satisfies Reply);
}
