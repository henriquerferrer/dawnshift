import { createFileRoute } from "@tanstack/react-router";
import { runQuery } from "../app/functions/runs.ts";
import { NoRun, Run } from "../app/screens/Run.tsx";

/** The number in the address, or undefined when no run can have it. */
const numberOf = (id: string) => (/^[1-9]\d{0,14}$/.test(id) ? Number(id) : undefined);

export const Route = createFileRoute("/runs/$id")({
  staticData: {
    kind: "page",
    title: "Run",
    nav: "runs",
    states: ["ready", "loading", "empty", "failed"],
    sample: "/runs/1",
  },
  loader: async ({ context: { queryClient }, params }) => {
    const id = numberOf(params.id);
    if (id !== undefined) await queryClient.query(runQuery(id));
  },
  // As on Waiting: a read that fails must not take away a screen that is there.
  shouldReload: ({ cause }) => cause === "enter",
  gcTime: 0,
  component: function RunPage() {
    const id = numberOf(Route.useParams().id);
    return id === undefined ? <NoRun /> : <Run key={id} id={id} />;
  },
});
