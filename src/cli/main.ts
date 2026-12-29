// The `dawnshift` command, for the owner at the computer that Dawnshift runs on.
import { z } from "zod";
import { type Db, openDb } from "../core/db/open.ts";
import { createPairingCode, listDevices, removeDevice } from "../core/devices.ts";
import { createDataDir, databasePath, readSettings, type Settings } from "../core/settings.ts";
import { ask, doctor, PATIENCE } from "./doctor.ts";

const USAGE = `Usage:
  dawnshift pair                 lets a new device in: prints an address and a code
  dawnshift devices              lists the paired devices
  dawnshift devices remove <id>  refuses a device from now on
  dawnshift test-alert           sends a test alert to each device that gets alerts
  dawnshift doctor               looks for what is missing here, and says how to fix it`;

const dir = createDataDir();

/**
 * Leaves it to the app and the runner to bring the database up to date. A command that did could do so
 * just after an undone update had put the version before back, which could not use it then.
 */
function open(): Db {
  try {
    return openDb(databasePath(dir), "normal", undefined, { mayUpgrade: false });
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
}

function withDb<T>(fn: (db: Db) => T): T {
  const db = open();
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

async function testAlert(): Promise<void> {
  const db = open();
  try {
    // It gives up on a push service sooner than this.
    const end = await ask(db, "test_alert", PATIENCE);
    if (end === "gone" || end === "late") {
      return fail("The runner has not answered, so it is not known whether anything was sent.");
    }
    if (end === "withdrawn") return fail("The runner is not answering, so nothing was sent.");
    if (!end.ok) return fail(`The test did not work: ${end.reason}`);
    const { sent } = z.object({ sent: z.int() }).parse(end.result);
    console.log(`Sent a test alert to ${sent} ${sent === 1 ? "device" : "devices"}.`);
  } finally {
    db.close();
  }
}

async function checkUp(): Promise<void> {
  let settings: Settings;
  try {
    settings = readSettings(dir);
  } catch (error) {
    return fail((error as Error).message);
  }
  console.log("Looking. This takes about a minute.\n");
  const db = open();
  try {
    if ((await doctor(db, dir, settings)) > 0) process.exitCode = 1;
  } finally {
    db.close();
  }
}

const args = process.argv.slice(2);
const [command, what, id = ""] = args;
if (command === "pair" && args.length === 1) pair();
else if (command === "devices" && args.length === 1) devices();
else if (command === "devices" && what === "remove" && args.length === 3 && /^\d+$/.test(id)) {
  remove(id);
} else if (command === "test-alert" && args.length === 1) await testAlert();
else if (command === "doctor" && args.length === 1) await checkUp();
else fail(USAGE);
