// What the app asks of a request: that it was sent to this app's address, by a page of this app,
// from a paired device. A demo has nothing to keep from anybody, so it asks less.
import { getCookie, getRequest } from "@tanstack/react-start/server";
import { listDevices, pairedDevice } from "../../core/devices.ts";
import { createDataDir, readSettings } from "../../core/settings.ts";
import { appDb, isDemo } from "../db.server.ts";
import { DEVICE_COOKIE } from "./cookie.ts";

let origins: readonly string[] | undefined;

/** Where this app is reached: the `origin` of the settings and, under `just dev`, this computer. */
function ownOrigins(): readonly string[] {
  if (!origins) {
    const { origin, port } = readSettings(createDataDir());
    const local = import.meta.env.DEV
      ? [`http://127.0.0.1:${port}`, `http://localhost:${port}`]
      : [];
    origins = origin ? [origin, ...local] : local;
  }
  return origins;
}

export function isOwnOrigin(origin: string | null): boolean {
  if (origin === null) return false;
  // A demo has any address that led to it, and its own pages are still the only ones that may write.
  if (isDemo()) {
    return URL.canParse(origin) && new URL(origin).host === getRequest().headers.get("Host");
  }
  return ownOrigins().includes(origin);
}

/** Goes by `Host` alone: the sender can put anything in `X-Forwarded-Host`. */
export function isOwnHost(host: string | null): boolean {
  return isDemo() || ownOrigins().some((origin) => new URL(origin).host === host);
}

/**
 * The number of the paired device that the current request comes from. Pairing is off in a demo: each
 * device there counts as the one that the demo began with.
 */
export function requestingDevice(): number | undefined {
  if (isDemo()) return listDevices(appDb())[0]?.id;
  const token = getCookie(DEVICE_COOKIE);
  return token ? pairedDevice(appDb(), token) : undefined;
}

/**
 * The device that the current request comes from, paired or not. `tailscale serve` puts its address
 * in this header, in place of whatever the device sent. Without it, the request was made on this
 * computer.
 */
export function requestAddress(): string {
  return getRequest().headers.get("X-Forwarded-For") ?? "this computer";
}
