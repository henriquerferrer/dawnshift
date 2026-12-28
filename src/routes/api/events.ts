import { createFileRoute } from "@tanstack/react-router";
import { requestingDevice } from "../../app/auth/request.server.ts";
import { appDb } from "../../app/db.server.ts";
import { eventStream } from "../../app/event-stream.server.ts";

export const Route = createFileRoute("/api/events")({
  staticData: { kind: "api" },
  server: {
    handlers: {
      GET: () => {
        // `requireDevice` has let it through, but the stream needs to know which device it is for.
        const device = requestingDevice();
        if (device === undefined) return new Response("Unauthorized", { status: 401 });
        return new Response(eventStream(appDb(), device), {
          headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store" },
        });
      },
    },
  },
});
