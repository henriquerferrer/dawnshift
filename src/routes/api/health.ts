import { createFileRoute } from "@tanstack/react-router";
import { appDb } from "../../app/db.server.ts";
import { version } from "../../app/version.ts";
import type { Health } from "../../core/contract.ts";
import { schemaVersion } from "../../core/db/open.ts";

export const Route = createFileRoute("/api/health")({
  staticData: { kind: "api" },
  server: {
    handlers: {
      GET: () =>
        Response.json({ ok: true, version, schema: schemaVersion(appDb()) } satisfies Health),
    },
  },
});
