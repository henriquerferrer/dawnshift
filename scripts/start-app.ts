// Runs the built app (`just build` first) on 127.0.0.1 and the port from the settings.
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { type Mode, openDb } from "../src/core/db/open.ts";
import { createDataDir, databasePath, readSettings } from "../src/core/settings.ts";

const LOCAL = "127.0.0.1";
const BUILT = fileURLToPath(new URL("../.output", import.meta.url));

/** Becomes the app. A demo has an address of its own to listen on, and says where its build is. */
export async function startApp(mode: Mode, host = LOCAL, built = BUILT): Promise<void> {
  const dir = createDataDir();
  const { port } = readSettings(dir);

  // A database this version cannot use stops the start here, not at the first request. It is closed
  // again before the app loads: the build has its own copy of SQLite, and two copies in one process
  // must not have the same file open.
  openDb(databasePath(dir), mode).close();

  process.env.HOST = mode === "demo" ? host : LOCAL;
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

  await import(pathToFileURL(join(built, "server/index.mjs")).href);
}

if (import.meta.main) await startApp("normal");
