// What stands before the pages, server routes and server functions. src/start.ts puts it there.
// Before it, src/server.ts looks at the address a request was sent to.
import { createCsrfMiddleware, createMiddleware, createServerOnlyFn } from "@tanstack/react-start";
import { pair } from "./pair.ts";
import { isOwnOrigin, requestingDevice } from "./request.server.ts";

/** What a device that is not paired may ask for. The rest is for paired devices. */
const OPEN: readonly string[] = ["/pair", "/api/health", pair.url];

const isRead = ({ method }: Request) => method === "GET" || method === "HEAD";

/**
 * Refuses a write from another site. Start's own check, below, goes by `Sec-Fetch-Site` when that
 * is there, and then does not look at `Origin`.
 */
export const requireOwnOrigin = createMiddleware().server(({ request, next }) =>
  isRead(request) || isOwnOrigin(request.headers.get("Origin"))
    ? next()
    : new Response("Forbidden", { status: 403 }),
);

/** Start adds this check by itself only when there is no src/start.ts. */
export const requireSameSite = createCsrfMiddleware({
  filter: ({ handlerType }) => handlerType === "serverFn",
  origin: createServerOnlyFn((origin: string) => isOwnOrigin(origin)),
});

/** Sends a page that a device may not see yet to /pair, and refuses anything else. */
export const requireDevice = createMiddleware().server(
  ({ request, pathname, handlerType, next }) => {
    if (OPEN.includes(pathname) || requestingDevice() !== undefined) return next();
    if (handlerType === "router" && !pathname.startsWith("/api/") && isRead(request)) {
      const to = encodeURIComponent(pathname + new URL(request.url).search);
      return new Response(null, { status: 307, headers: { Location: `/pair?to=${to}` } });
    }
    return new Response("Unauthorized", { status: 401 });
  },
);

/**
 * The same check for a server function that a page calls while it is rendered: that is a call within
 * the process, and no request. It has to be another middleware than the one above, because Start
 * skips one that has run for the request already, and that let /pair through.
 */
export const requireDeviceInProcess = createMiddleware({ type: "function" }).server(
  ({ serverFnMeta, next }) => {
    if (!pair.url.endsWith(`/${serverFnMeta.id}`) && requestingDevice() === undefined) {
      throw new Error("This device is not paired.");
    }
    return next();
  },
);
