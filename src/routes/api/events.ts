import { createFileRoute } from "@tanstack/react-router";
import { appDb } from "../../app/db.server.ts";
import { eventStream } from "../../app/event-stream.server.ts";

export const Route = createFileRoute("/api/events")({
  staticData: { kind: "api" },
  server: {
    handlers: {
      GET: () =>
        new Response(eventStream(appDb()), {
          headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store" },
        }),
    },
  },
});
