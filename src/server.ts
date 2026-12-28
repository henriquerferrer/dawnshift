import handler, { createServerEntry } from "@tanstack/react-start/server-entry";
import { isOwnHost } from "./app/auth/request.server.ts";

// Refuses a request to any other address than the app's own. This comes before Start itself, which
// answers a few requests, such as one for `//`, before the middleware in src/start.ts runs.
export default createServerEntry({
  fetch: (request, ...rest) =>
    isOwnHost(request.headers.get("Host"))
      ? handler.fetch(request, ...rest)
      : new Response("Forbidden", { status: 403 }),
});
