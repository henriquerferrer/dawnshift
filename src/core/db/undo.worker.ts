// A program for undo.test.ts whose latest change stays in the write-ahead log.
import { openDb, write } from "./open.ts";

const db = openDb(process.argv[2] as string, "normal");
write(db, () =>
  db.exec("INSERT INTO devices (name, token_hash, paired_at) VALUES ('In the log', 'hash', 1)"),
);
process.send?.("saved");
setInterval(() => {}, 1000);
