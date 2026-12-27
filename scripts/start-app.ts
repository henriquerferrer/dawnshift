// Runs the built app (`just build` first) on 127.0.0.1 and the port from the settings.
import { openDb } from "../src/core/db/open.ts";
import { createDataDir, databasePath, readSettings } from "../src/core/settings.ts";

const dir = createDataDir();
const { port } = readSettings(dir);

// A database this version cannot use stops the start here, not at the first request. It is closed
// again before the app loads: the build has its own copy of SQLite, and two copies in one process
// must not have the same file open.
openDb(databasePath(dir), "normal").close();

process.env.HOST = "127.0.0.1";
process.env.PORT = String(port);
// Nitro prefers the first three over the two above, and serves https when the last two are set.
for (const name of [
  "NITRO_HOST",
  "NITRO_PORT",
  "NITRO_UNIX_SOCKET",
  "NITRO_SSL_CERT",
  "NITRO_SSL_KEY",
]) {
  delete process.env[name];
}

await import(new URL("../.output/server/index.mjs", import.meta.url).href);
