// Which devices get alerts. The app saves a browser's subscription, and the runner sends to it.
import { signal } from "./changes.ts";
import type { AlertSubscription } from "./contract.ts";
import { type Db, write } from "./db/open.ts";

/** A device that gets alerts. `id` is the number of the subscription. */
export type Subscription = AlertSubscription & { id: number; name: string };

/** The push services of the browsers there are. An endpoint is an address that the runner calls. */
const PUSH_SERVICES =
  /^https:\/\/(fcm\.googleapis\.com|jmt17\.google\.com|updates\.push\.services\.mozilla\.com|[\w-]+\.push\.apple\.com|[\w-]+\.notify\.windows\.com)\//;

/** Whether an endpoint is at one of them, so that the runner calls nothing else for a device. */
export function isPushService(endpoint: string): boolean {
  return URL.canParse(endpoint) && PUSH_SERVICES.test(new URL(endpoint).href);
}

/** The public half of the runner's keys. Undefined until a runner has started. */
export function publicKey(db: Db): string | undefined {
  return db.prepare<[], string>("SELECT public_key FROM push_key").pluck().get();
}

/** For the runner, when it starts. A subscription works only with the key it was made with. */
export function savePublicKey(db: Db, key: string): void {
  if (publicKey(db) === key) return;
  write(db, () => {
    remove(db, "true");
    db.prepare(
      `INSERT INTO push_key (id, public_key) VALUES (1, ?)
       ON CONFLICT (id) DO UPDATE SET public_key = excluded.public_key`,
    ).run(key);
    signal(db, "alerts", "key");
  });
}

/** Saves where a device gets its alerts from now on. */
export function saveSubscription(
  db: Db,
  deviceId: number,
  { endpoint, keys }: AlertSubscription,
): void {
  write(db, () => {
    // The same browser, from when it was paired before.
    remove(db, "endpoint = ? AND device_id <> ?", endpoint, deviceId);
    const id = db
      .prepare<[number, string, string, string], number>(
        `INSERT INTO push_subscriptions (device_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?)
         ON CONFLICT (device_id) DO UPDATE
           SET endpoint = excluded.endpoint, p256dh = excluded.p256dh, auth = excluded.auth
         RETURNING id`,
      )
      .pluck()
      .get(deviceId, endpoint, keys.p256dh, keys.auth) as number;
    signal(db, "alerts", id);
  });
}

/** For the runner, when the push service says that `endpoint` is gone. The device can have a new one. */
export function removeSubscription(db: Db, id: number, endpoint: string): void {
  write(db, () => remove(db, "id = ? AND endpoint = ?", id, endpoint));
}

export function removeSubscriptionOf(db: Db, deviceId: number): void {
  write(db, () => remove(db, "device_id = ?", deviceId));
}

/** Belongs in a `write`. The alerts that wait for a subscription go with it. */
function remove(db: Db, which: string, ...values: (string | number)[]): void {
  const removed = db
    .prepare<(string | number)[], number>(
      `DELETE FROM push_subscriptions WHERE ${which} RETURNING id`,
    )
    .pluck()
    .all(...values);
  for (const id of removed) signal(db, "alerts", id);
}

type Row = { id: number; name: string; endpoint: string; p256dh: string; auth: string };

const SELECT = `SELECT push_subscriptions.id, name, endpoint, p256dh, auth
  FROM push_subscriptions JOIN devices ON devices.id = device_id`;

const fromRow = ({ p256dh, auth, ...rest }: Row): Subscription => ({
  ...rest,
  keys: { p256dh, auth },
});

export function subscriptions(db: Db): Subscription[] {
  return db.prepare<[], Row>(`${SELECT} ORDER BY push_subscriptions.id`).all().map(fromRow);
}

export function subscriptionOf(db: Db, deviceId: number): Subscription | undefined {
  const row = db.prepare<[number], Row>(`${SELECT} WHERE device_id = ?`).get(deviceId);
  return row && fromRow(row);
}
