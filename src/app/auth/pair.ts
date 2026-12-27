import { createServerFn } from "@tanstack/react-start";
import { setCookie } from "@tanstack/react-start/server";
import { type PairRefusal, PairRequest } from "../../core/contract.ts";
import { pairDevice } from "../../core/devices.ts";
import { appDb } from "../db.server.ts";
import { COOKIE_OPTIONS, DEVICE_COOKIE } from "./cookie.ts";
import { requestAddress } from "./request.server.ts";

type Answer = { ok: true } | { ok: false; reason: PairRefusal };

/** Pairs the device that sends the right code. A server function that writes uses POST. */
export const pair = createServerFn({ method: "POST" })
  .validator(PairRequest)
  .handler(({ data }): Answer => {
    const result = pairDevice(appDb(), { ...data, address: requestAddress() });
    if (!result.ok) return result;
    setCookie(DEVICE_COOKIE, result.token, COOKIE_OPTIONS);
    // The token goes in the cookie alone, where no script can read it.
    return { ok: true };
  });
