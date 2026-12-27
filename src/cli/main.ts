// The `dawnshift` command, for the owner at the computer that Dawnshift runs on.
import { type Db, openDb } from "../core/db/open.ts";
import { createPairingCode, listDevices, removeDevice } from "../core/devices.ts";
import { createDataDir, databasePath, readSettings } from "../core/settings.ts";

const USAGE = `Usage:
  dawnshift pair                 lets a new device in: prints an address and a code
  dawnshift devices              lists the paired devices
  dawnshift devices remove <id>  refuses a device from now on`;

const dir = createDataDir();

function withDb<T>(fn: (db: Db) => T): T {
  const db = openDb(databasePath(dir), "normal");
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

function fail(why: string): void {
  console.error(why);
  process.exitCode = 1;
}

function pair(): void {
  const { origin, port } = readSettings(dir);
  if (!origin) {
    console.error(
      `settings.json in ${dir} has no "origin", so only \`just dev\` answers, and only on this computer.`,
    );
  }
  const code = withDb(createPairingCode);
  console.log(`On the device, open ${origin ?? `http://127.0.0.1:${port}`}/pair and enter:

  ${code}

The code works once, for the next 10 minutes.`);
}

/** Such as 2026-12-27 14:05, in the time zone of this computer. */
const time = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short" });

function devices(): void {
  const paired = withDb(listDevices);
  if (paired.length === 0) console.log("No device is paired.");
  const width = Math.max(...paired.map(({ name }) => name.length));
  for (const { id, name, pairedAt } of paired) {
    console.log(`${String(id).padEnd(3)}  ${name.padEnd(width)}  paired ${time.format(pairedAt)}`);
  }
}

function remove(id: string): void {
  const name = withDb((db) => removeDevice(db, Number(id)));
  if (name === undefined) fail(`There is no device ${id}. \`dawnshift devices\` lists them.`);
  else console.log(`Removed ${name}.`);
}

const args = process.argv.slice(2);
const [command, what, id = ""] = args;
if (command === "pair" && args.length === 1) pair();
else if (command === "devices" && args.length === 1) devices();
else if (command === "devices" && what === "remove" && args.length === 3 && /^\d+$/.test(id)) {
  remove(id);
} else fail(USAGE);
