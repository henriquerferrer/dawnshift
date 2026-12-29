import { generateRequestDetails } from "web-push";
import type { Alert, AlertSubscription } from "../../core/contract.ts";
import type { Keys } from "./keys.ts";

/**
 * Gives an alert to the push service of a device. `gone`: that will never take one for this
 * subscription again. Throws when another try may work.
 */
export type Send = (to: AlertSubscription, alert: Alert) => Promise<"sent" | "gone">;

const TIME_LIMIT = 10_000;
/** Where the owner of a push service can read who calls it. Apple refuses a request without one. */
const SUBJECT = "https://github.com/henriquerferrer/dawnshift";

export function pushSender(keys: Keys): Send {
  return async (to, alert) => {
    const { headers, body } = generateRequestDetails(to, JSON.stringify(alert), {
      vapidDetails: { subject: SUBJECT, ...keys },
      urgency: "high",
      // Of two with the same topic, a device that was off gets the last one alone.
      topic: alert.tag,
    });
    const { host } = new URL(to.endpoint);
    let response: Response;
    try {
      response = await fetch(to.endpoint, {
        method: "POST",
        headers: Object.entries(headers).map(([name, value]) => [name, String(value)]),
        body: body && new Uint8Array(body),
        redirect: "manual",
        signal: AbortSignal.timeout(TIME_LIMIT),
      });
    } catch (error) {
      const { message, cause } = error as Error;
      const why = cause instanceof Error ? cause.message || cause.name : message;
      throw new Error(`${host} could not be reached: ${why}`);
    }
    const text = await response.text().catch(() => "");
    if (response.ok) return "sent";
    if (response.status === 404 || response.status === 410) return "gone";
    const why = text.trim() && `: ${text.trim().slice(0, 200)}`;
    throw new Error(`the push service answered ${response.status}${why}`);
  };
}
