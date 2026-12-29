import { createFileRoute, redirect } from "@tanstack/react-router";
import { getRunToShow } from "../app/functions/runs.ts";
import { NoRuns } from "../app/screens/Run.tsx";

/** Leads on to the open run, else to the latest. */
export const Route = createFileRoute("/runs/")({
  staticData: {
    kind: "page",
    title: "Runs",
    nav: "runs",
    states: ["ready", "loading", "empty", "failed"],
  },
  loader: async () => {
    const id = await getRunToShow();
    if (id !== null) {
      throw redirect({ to: "/runs/$id", params: { id: String(id) }, replace: true });
    }
  },
  gcTime: 0,
  component: NoRuns,
});
