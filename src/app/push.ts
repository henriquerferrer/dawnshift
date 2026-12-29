// What the browser knows of alerts: whether it can show them, may show them, and where it gets them.
import type { AlertSubscription } from "../core/contract.ts";

/**
 * `not_installed`: an iPhone or iPad, where a page can show alerts once it is on the home screen.
 * `subscribed` is the address that this browser gets its alerts at, or null when it has none.
 */
export type Browser =
  | { can: false; because: "not_installed" | "unsupported" | "blocked" }
  | { can: true; subscribed: string | null };

const WORKER = "/sw.js";

export function startServiceWorker(): void {
  // It is there from an earlier visit, or it can be started at the next one.
  navigator.serviceWorker?.register(WORKER).catch(() => {});
}

export async function readBrowser(): Promise<Browser> {
  if (!("serviceWorker" in navigator && "PushManager" in window && "Notification" in window)) {
    // Safari on an iPhone or iPad alone has this, and it is false on an ordinary page.
    const installed = (navigator as { standalone?: boolean }).standalone;
    return { can: false, because: installed === false ? "not_installed" : "unsupported" };
  }
  if (Notification.permission === "denied") return { can: false, because: "blocked" };
  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager.getSubscription();
  return {
    can: true,
    subscribed: (Notification.permission === "granted" && subscription?.endpoint) || null,
  };
}

/** Asks the browser for an address to get alerts at. `key` is the runner's public key. */
export async function subscribe(key: string): Promise<AlertSubscription> {
  await navigator.serviceWorker.register(WORKER);
  const { pushManager } = await navigator.serviceWorker.ready;
  // One that is there still can be of an earlier key, or gone at the push service.
  await (await pushManager.getSubscription())?.unsubscribe();
  const made = await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  // The server checks that it is all there.
  return made.toJSON() as AlertSubscription;
}

export async function unsubscribe(): Promise<void> {
  const registration = await navigator.serviceWorker.getRegistration();
  await (await registration?.pushManager.getSubscription())?.unsubscribe();
}
