// The devices that may use the app. The `dawnshift` command makes a code, and a device that enters
// it gets a token of its own. The database holds hashes of both, never the code or the token.
import { createHash, randomBytes, randomInt } from "node:crypto";
import { removeSubscriptionOf } from "./alerts.ts";
import { clock } from "./clock.ts";
import type { PairRefusal } from "./contract.ts";
import { type Db, write } from "./db/open.ts";

export type Device = { id: number; name: string; pairedAt: number };
export type PairResult = { ok: true; token: string } | { ok: false; reason: PairRefusal };

const CODE_LENGTH = 8;
/** Without 0 and O, 1, I and L, and U, which looks like V. */
const CODE_CHARACTERS = "ABCDEFGHJKMNPQRSTVWXYZ23456789";
const CODE_LASTS = 10 * 60_000;
const WRONG_TRIES = 5;
const TRIES_COUNT_FOR = 60_000;

const hashOf = (secret: string) => createHash("sha256").update(secret).digest("hex");

/** A new code. It works once, for 10 minutes. */
export function createPairingCode(db: Db): string {
  let code = "";
  while (code.length < CODE_LENGTH) code += CODE_CHARACTERS[randomInt(CODE_CHARACTERS.length)];
  write(db, () => {
    const now = clock.now();
    db.prepare("DELETE FROM pairing_codes WHERE made_at <= ?").run(now - CODE_LASTS);
    db.prepare("INSERT INTO pairing_codes (code_hash, made_at) VALUES (?, ?)").run(
      hashOf(code),
      now,
    );
  });
  return code;
}

/**
 * Pairs a device that sends a code which still works. `address` is where the request came from:
 * wrong tries are counted for each, so that one device cannot use up the tries of another.
 */
export function pairDevice(
  db: Db,
  { code, name, address }: { code: string; name: string; address: string },
): PairResult {
  return write(db, () => {
    const now = clock.now();
    db.prepare("DELETE FROM pairing_tries WHERE at <= ?").run(now - TRIES_COUNT_FOR);
    const tries = db
      .prepare<[string], number>("SELECT count(*) FROM pairing_tries WHERE address = ?")
      .pluck()
      .get(address);
    if ((tries ?? 0) >= WRONG_TRIES) return { ok: false, reason: "too_many_tries" };

    const typed = code.replace(/\s/g, "").toUpperCase();
    const used = db
      .prepare("DELETE FROM pairing_codes WHERE code_hash = ? AND made_at > ?")
      .run(hashOf(typed), now - CODE_LASTS);
    if (used.changes !== 1) {
      db.prepare("INSERT INTO pairing_tries (address, at) VALUES (?, ?)").run(address, now);
      return { ok: false, reason: "wrong_code" };
    }
    const token = randomBytes(32).toString("base64url");
    db.prepare("INSERT INTO devices (name, token_hash, paired_at) VALUES (?, ?, ?)").run(
      name,
      hashOf(token),
      now,
    );
    return { ok: true, token };
  });
}

/** The number of the device that has this token. */
export function pairedDevice(db: Db, token: string): number | undefined {
  return db
    .prepare<[string], number>("SELECT id FROM devices WHERE token_hash = ?")
    .pluck()
    .get(hashOf(token));
}

/** Whether this device has not been removed. */
export function isPaired(db: Db, id: number): boolean {
  return db.prepare("SELECT 1 FROM devices WHERE id = ?").get(id) !== undefined;
}

export function listDevices(db: Db): Device[] {
  return db
    .prepare<[], Device>("SELECT id, name, paired_at AS pairedAt FROM devices ORDER BY id")
    .all();
}

/**
 * Refuses the device from now on, and sends it no more alerts. Returns its name, or nothing when
 * there is no such device.
 */
export function removeDevice(db: Db, id: number): string | undefined {
  return write(db, () => {
    removeSubscriptionOf(db, id);
    return db
      .prepare<[number], string>("DELETE FROM devices WHERE id = ? RETURNING name")
      .pluck()
      .get(id);
  });
}
