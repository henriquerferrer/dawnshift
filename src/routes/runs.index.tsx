import { createFileRoute, redirect } from "@tanstack/react-router";
import { runToShowQuery } from "../app/functions/runs.ts";
import { NoRuns } from "../app/screens/Run.tsx";

/** Leads on to the open run, else to the latest. */
export const Route = createFileRoute("/runs/")({
  staticData: {
    kind: "page",
    title: "Runs",
    nav: "runs",
    states: ["ready", "loading", "empty", "failed"],
  },
  loader: async ({ context: { queryClient } }) => {
    const id = await queryClient.query(runToShowQuery);
    if (id !== null) {
      throw redirect({ to: "/runs/$id", params: { id: String(id) }, replace: true });
    }
  },
  // As on Waiting: a read that fails must not take away a screen that is there.
  shouldReload: ({ cause }) => cause === "enter",
  gcTime: 0,
  component: NoRuns,
});
