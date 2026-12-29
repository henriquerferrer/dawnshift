import { request } from "node:http";
import { Health } from "../core/contract.ts";
import type { Settings } from "../core/settings.ts";

/**
 * Asks the app for `/api/health`. `health` is missing when what answers is not the app, or when it
 * refuses. Returns nothing when there is no answer.
 */
export function askApp({
  port,
  origin,
}: Pick<Settings, "port" | "origin">): Promise<
  { status: number | undefined; health?: Health } | undefined
> {
  return new Promise((done) => {
    // The app refuses each other address than its own.
    const headers = origin ? { host: new URL(origin).host } : {};
    const options = { host: "127.0.0.1", port, path: "/api/health", headers, timeout: 10_000 };
    const asked = request(options, (response) => {
      let text = "";
      response.setEncoding("utf8").on("data", (part) => {
        text += part;
      });
      response.on("close", () => {
        const health = healthIn(text);
        done({ status: response.statusCode, ...(health && { health }) });
      });
    });
    asked.on("timeout", () => asked.destroy());
    asked.on("error", () => done(undefined));
    asked.end();
  });
}

function healthIn(text: string): Health | undefined {
  try {
    return Health.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
}
