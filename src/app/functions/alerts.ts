import { queryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import {
  isPushService,
  publicKey,
  removeSubscriptionOf,
  saveSubscription,
  subscriptionOf,
} from "../../core/alerts.ts";
import { sendCommand } from "../../core/commands.ts";
import { AlertSubscription } from "../../core/contract.ts";
import { requestingDevice } from "../auth/request.server.ts";
import { appDb } from "../db.server.ts";

/** The device that asks. The middleware lets no other through. */
function device(): number {
  const id = requestingDevice();
  if (id === undefined) throw new Error("This device is not paired.");
  return id;
}

/**
 * What the asking device needs to know: the runner's public key, or null before a runner has
 * started, and where the device gets its alerts, or null when it gets none.
 */
const getAlerts = createServerFn({ method: "GET" }).handler(() => ({
  key: publicKey(appDb()) ?? null,
  endpoint: subscriptionOf(appDb(), device())?.endpoint ?? null,
}));

export const alertsQuery = queryOptions({ queryKey: ["alerts"], queryFn: () => getAlerts() });

/** Sends the asking device its alerts from now on. False when its push service is not a known one. */
export const turnOnAlerts = createServerFn({ method: "POST" })
  .validator(AlertSubscription)
  .handler(({ data }) => {
    if (!isPushService(data.endpoint)) return false;
    saveSubscription(appDb(), device(), data);
    return true;
  });

export const turnOffAlerts = createServerFn({ method: "POST" }).handler(() =>
  removeSubscriptionOf(appDb(), device()),
);

/** Asks the runner to send a test to each device that gets alerts. Returns the command's id. */
export const sendTestAlert = createServerFn({ method: "POST" }).handler(() =>
  sendCommand(appDb(), "test_alert"),
);
